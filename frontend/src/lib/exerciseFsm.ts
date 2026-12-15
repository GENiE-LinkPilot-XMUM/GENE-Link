import { CameraView, ExerciseId } from "./types";

export type FaultReason = "knee_valgus" | "extension_lag" | "over_limit";

export interface FsmConfig {
  exercise: ExerciseId;
  capAngleDeg: number; // phase safety cap for knee flexion (or SLR cap)
  view: CameraView;
}

export interface FsmFrameInput {
  kneeFlexionDeg: number;
  slrElevationDeg: number;
  valgusRatio: number;
  dtSec: number;
}

export interface FsmStepResult {
  phase: "idle" | "active" | "hold";
  primaryAngleDeg: number;
  secondaryValue: number;
  isFault: boolean;
  activeFaults: FaultReason[];
  newFaultEvent: FaultReason | null; // fires once per rep per fault type for keyframe capture
  repCompleted: boolean;
  cueText: string;
}

export interface SessionCounters {
  reps: number;
  maxPrimaryAngle: number;
  maxKneeFlexion: number;
  valgusEvents: number;
  extensionLagEvents: number;
  overLimitEvents: number;
  holdsSec: number[];
}

/**
 * Thresholds aligned for prototype & Member C QA calibration.
 * See docs/TEAM_ALIGNMENT.md for clinical threshold sign-off.
 */
export const FSM_THRESHOLDS = {
  // Straight Leg Raise (SLR)
  SLR_START_DEG: 15,
  SLR_END_DEG: 10,
  SLR_MIN_REP_DEG: 28,
  SLR_EXTENSION_LAG_DEG: 15, // Knee bend > 15° during lift = Extension Lag
  SLR_LAG_DEBOUNCE_SEC: 0.18,

  // Mini Squat (Valgus Guard)
  SQUAT_START_DEG: 15,
  SQUAT_END_DEG: 8,
  SQUAT_MIN_REP_DEG: 20,
  VALGUS_RATIO_LIMIT: 0.07,
  VALGUS_DEBOUNCE_SEC: 0.15,

  // Seated Knee Flexion
  SEATED_START_DEG: 22,
  SEATED_END_DEG: 14,
  SEATED_MIN_REP_DEG: 28,
} as const;

export class ExerciseFSM {
  private config: FsmConfig;
  private state: "idle" | "active" = "idle";
  private repPeak = 0;
  private repHoldSec = 0;
  private faultDebounce = { valgus: 0, lag: 0, over: 0 };
  private repFaultFlags = { valgus: false, lag: false, over: false };

  public counters: SessionCounters = this.emptyCounters();

  constructor(config: FsmConfig) {
    this.config = config;
  }

  private emptyCounters(): SessionCounters {
    return {
      reps: 0,
      maxPrimaryAngle: 0,
      maxKneeFlexion: 0,
      valgusEvents: 0,
      extensionLagEvents: 0,
      overLimitEvents: 0,
      holdsSec: [],
    };
  }

  updateConfig(partial: Partial<FsmConfig>): void {
    const exerciseChanged = partial.exercise && partial.exercise !== this.config.exercise;
    this.config = { ...this.config, ...partial };
    if (exerciseChanged) {
      this.resetRep();
    }
  }

  resetSession(): void {
    this.counters = this.emptyCounters();
    this.resetRep();
  }

  private resetRep(): void {
    this.state = "idle";
    this.repPeak = 0;
    this.repHoldSec = 0;
    this.faultDebounce = { valgus: 0, lag: 0, over: 0 };
    this.repFaultFlags = { valgus: false, lag: false, over: false };
  }

  step(input: FsmFrameInput, isRecording: boolean): FsmStepResult {
    const { exercise, capAngleDeg, view } = this.config;
    const { kneeFlexionDeg, slrElevationDeg, valgusRatio, dtSec } = input;

    let primaryAngleDeg = kneeFlexionDeg;
    let secondaryValue = valgusRatio;
    let startDeg: number = FSM_THRESHOLDS.SQUAT_START_DEG;
    let endDeg: number = FSM_THRESHOLDS.SQUAT_END_DEG;
    let minRepDeg: number = FSM_THRESHOLDS.SQUAT_MIN_REP_DEG;

    if (exercise === "slr") {
      primaryAngleDeg = slrElevationDeg;
      secondaryValue = kneeFlexionDeg; // Knee bend during SLR = Extension Lag metric
      startDeg = FSM_THRESHOLDS.SLR_START_DEG;
      endDeg = FSM_THRESHOLDS.SLR_END_DEG;
      minRepDeg = FSM_THRESHOLDS.SLR_MIN_REP_DEG;
    } else if (exercise === "seated_flexion") {
      primaryAngleDeg = kneeFlexionDeg;
      secondaryValue = capAngleDeg;
      startDeg = FSM_THRESHOLDS.SEATED_START_DEG;
      endDeg = FSM_THRESHOLDS.SEATED_END_DEG;
      minRepDeg = FSM_THRESHOLDS.SEATED_MIN_REP_DEG;
    }

    const activeFaults: FaultReason[] = [];
    let newFaultEvent: FaultReason | null = null;
    let repCompleted = false;

    // Evaluate instantaneous biomechanical faults
    const isOverLimit = primaryAngleDeg > capAngleDeg;
    const isExtensionLag =
      exercise === "slr" &&
      primaryAngleDeg >= FSM_THRESHOLDS.SLR_START_DEG &&
      kneeFlexionDeg > FSM_THRESHOLDS.SLR_EXTENSION_LAG_DEG;
    const isKneeValgus =
      exercise === "mini_squat" &&
      view === "front" &&
      kneeFlexionDeg >= FSM_THRESHOLDS.SQUAT_START_DEG &&
      valgusRatio > FSM_THRESHOLDS.VALGUS_RATIO_LIMIT;

    if (isOverLimit) activeFaults.push("over_limit");
    if (isExtensionLag) activeFaults.push("extension_lag");
    if (isKneeValgus) activeFaults.push("knee_valgus");

    if (isRecording) {
      this.counters.maxPrimaryAngle = Math.max(this.counters.maxPrimaryAngle, primaryAngleDeg);
      this.counters.maxKneeFlexion = Math.max(this.counters.maxKneeFlexion, kneeFlexionDeg);

      if (this.state === "idle" && primaryAngleDeg >= startDeg) {
        this.resetRep();
        this.state = "active";
      }

      if (this.state === "active") {
        this.repPeak = Math.max(this.repPeak, primaryAngleDeg);
        if (primaryAngleDeg >= 0.8 * this.repPeak && this.repPeak >= minRepDeg * 0.7) {
          this.repHoldSec += dtSec;
        }

        // Over-limit event (immediate)
        if (isOverLimit && !this.repFaultFlags.over) {
          this.repFaultFlags.over = true;
          this.counters.overLimitEvents += 1;
          newFaultEvent = "over_limit";
        }

        // Extension lag (debounced to prevent single-frame jitter false positives)
        if (isExtensionLag) {
          this.faultDebounce.lag += dtSec;
          if (this.faultDebounce.lag >= FSM_THRESHOLDS.SLR_LAG_DEBOUNCE_SEC && !this.repFaultFlags.lag) {
            this.repFaultFlags.lag = true;
            this.counters.extensionLagEvents += 1;
            newFaultEvent = newFaultEvent ?? "extension_lag";
          }
        } else {
          this.faultDebounce.lag = 0;
        }

        // Knee valgus (debounced)
        if (isKneeValgus) {
          this.faultDebounce.valgus += dtSec;
          if (this.faultDebounce.valgus >= FSM_THRESHOLDS.VALGUS_DEBOUNCE_SEC && !this.repFaultFlags.valgus) {
            this.repFaultFlags.valgus = true;
            this.counters.valgusEvents += 1;
            newFaultEvent = newFaultEvent ?? "knee_valgus";
          }
        } else {
          this.faultDebounce.valgus = 0;
        }

        // Rep completion transition
        if (primaryAngleDeg < endDeg) {
          if (this.repPeak >= minRepDeg) {
            this.counters.reps += 1;
            this.counters.holdsSec.push(this.repHoldSec);
            repCompleted = true;
          }
          this.resetRep();
        }
      }
    }

    let cueText = "Good alignment — move smoothly";
    if (isOverLimit) {
      cueText = `Exceeds ${capAngleDeg}° safe cap — ease back immediately`;
    } else if (isExtensionLag) {
      cueText = `Extension lag (${Math.round(kneeFlexionDeg)}° knee bend) — lock knee straight`;
    } else if (isKneeValgus) {
      cueText = "Knee valgus detected — align knee over toes";
    } else if (this.state === "active" && this.repHoldSec >= 0.8) {
      cueText = "Great hold — lower slowly with control";
    }

    const phase: "idle" | "active" | "hold" =
      this.state === "active"
        ? this.repHoldSec >= 0.6
          ? "hold"
          : "active"
        : "idle";

    return {
      phase,
      primaryAngleDeg,
      secondaryValue,
      isFault: activeFaults.length > 0,
      activeFaults,
      newFaultEvent,
      repCompleted,
      cueText,
    };
  }
}

/**
 * A joint the model cannot see (off-frame or low visibility) is a guess. Guessed legs must never count reps or
 * trigger the cap, so a frame only counts when hip, knee and ankle are all inside the image and clearly seen.
 */
export function legInView(joints: Array<{ x: number; y: number; visibility?: number } | undefined>, minVis = 0.5): boolean {
  return joints.every(
    (j) => !!j && j.x >= 0 && j.x <= 1 && j.y >= 0 && j.y <= 1 && (j.visibility ?? 1) >= minVis
  );
}

/**
 * Front-view knee flexion comes from MediaPipe world landmarks, whose depth estimate reads a straight standing
 * knee as roughly 15-28 deg. Without removing that, the angle never drops below SQUAT_END_DEG and no rep ends.
 * The patient stands tall for about 1 s at session start; the median of a still window becomes the zero.
 * shortcut: a patient who stands still but bent (<= MAX_OFFSET_DEG) would be zeroed there; replace with a
 * goniometer-fitted correction once the MAE study gives per-angle error.
 */
export const CALIB = { FRAMES: 30, MAX_SPREAD_DEG: 6, MAX_OFFSET_DEG: 25, TIMEOUT_FRAMES: 150 } as const;

/** Offset in degrees once the last CALIB.FRAMES samples are still and plausibly straight, else null (keep waiting). */
export function standingOffset(samples: number[]): number | null {
  if (samples.length < CALIB.FRAMES) return null;
  const s = samples.slice(-CALIB.FRAMES).sort((a, b) => a - b);
  const spread = s[Math.floor(s.length * 0.9)] - s[Math.floor(s.length * 0.1)];
  const median = s[s.length >> 1];
  return spread <= CALIB.MAX_SPREAD_DEG && median <= CALIB.MAX_OFFSET_DEG ? median : null;
}
