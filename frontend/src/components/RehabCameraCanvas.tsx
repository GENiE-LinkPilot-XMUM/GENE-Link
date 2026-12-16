"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EXERCISES } from "@/lib/exercises";
import { CALIB, ExerciseFSM, FaultReason, legInView, SessionCounters, standingOffset } from "@/lib/exerciseFsm";
import { OneEuroFilter } from "@/lib/oneEuroFilter";
import { BiomechanicsFrame, extractBiomechanics, Point2D } from "@/lib/poseMath";
import { CameraView, ErrorKeyframe, ExerciseId, RepCapture, TargetSide } from "@/lib/types";
import { isVoiceEnabled, VOICE_MUTE_EVENT, VoiceCoach } from "@/lib/voiceCoach";

export type VideoSourceMode = "camera" | "preset" | "synthetic";

/**
 * MediaPipe Pose returns 33 landmarks. We only *measure* hip/knee/ankle (plus shoulder for SLR), but we
 * draw the whole body so it is obvious that full pose tracking is running. Face landmarks (0-10) are
 * skipped: they jitter and add nothing to a rehab demo.
 */
const BODY_CONNECTIONS: Array<[number, number]> = [
  [11, 12], [11, 23], [12, 24], [23, 24],                        // shoulders + trunk
  [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],    // left arm
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],    // right arm
  [23, 25], [25, 27], [27, 29], [27, 31], [29, 31],              // left leg
  [24, 26], [26, 28], [28, 30], [28, 32], [30, 32],              // right leg
];

export interface LiveTelemetry {
  primaryAngleDeg: number;
  rawPrimaryAngleDeg: number;
  secondaryValue: number;
  kneeFlexionDeg: number;
  slrElevationDeg: number;
  valgusRatio: number;
  phase: "idle" | "active" | "hold";
  isFault: boolean;
  activeFaults: FaultReason[];
  cueText: string;
  usedWorldLandmarks: boolean;
  /** How many of the 33 pose landmarks were received this frame (0 when nothing is detected). */
  landmarkCount: number;
  /** "2D" = image-plane angle (accurate for side views), "3D" = world landmarks (needed for front views). */
  angleSource: "2D" | "3D";
  confidence: number;
  detectedSide: "L" | "R";
  counters: SessionCounters;
}

interface Props {
  exercise: ExerciseId;
  capAngleDeg: number;
  targetReps: number;
  view: CameraView;
  preferredSide: TargetSide;
  isRecording: boolean;
  injectFault: boolean;
  sessionResetToken: number;
  onTelemetry: (t: LiveTelemetry) => void;
  onKeyframeCaptured: (kf: ErrorKeyframe) => void;
  /** Fires once per completed rep with its phase-normalised angle trace (reference matching). */
  onRepCaptured?: (rep: RepCapture) => void;
  onStatusChange?: (msg: string) => void;
  onSourceModeChange?: (mode: VideoSourceMode) => void;
  /** True when a frame source is actually live (camera running / preset loaded / synthetic). */
  onSourceReady?: (ready: boolean) => void;
}

const DEFAULT_TELEMETRY: LiveTelemetry = {
  primaryAngleDeg: 0,
  rawPrimaryAngleDeg: 0,
  secondaryValue: 0,
  kneeFlexionDeg: 0,
  slrElevationDeg: 0,
  valgusRatio: 0,
  phase: "idle",
  isFault: false,
  activeFaults: [],
  cueText: "Stand in frame to begin",
  usedWorldLandmarks: true,
  landmarkCount: 0,
  angleSource: "3D",
  confidence: 0,
  detectedSide: "L",
  counters: {
    reps: 0,
    maxPrimaryAngle: 0,
    maxKneeFlexion: 0,
    valgusEvents: 0,
    extensionLagEvents: 0,
    overLimitEvents: 0,
    holdsSec: [],
  },
};

export function RehabCameraCanvas({
  exercise,
  capAngleDeg,
  targetReps,
  view,
  preferredSide,
  isRecording,
  injectFault,
  sessionResetToken,
  onTelemetry,
  onKeyframeCaptured,
  onRepCaptured,
  onStatusChange,
  onSourceModeChange,
  onSourceReady,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Per-rep angle trace, used to compare the user's movement pattern against a recorded reference rep.
  const repTraceRef = useRef<Array<{ t: number; a: number }>>([]);
  const repStartRef = useRef<number>(0);
  const repIndexRef = useRef<number>(0);
  const prevPhaseRef = useRef<LiveTelemetry["phase"]>("idle");
  const lastLandmarksRef = useRef<Point2D[] | null>(null);
  const lastOverlayRef = useRef<{
    bio: BiomechanicsFrame;
    primaryAngle: number;
    kneeAngle: number;
    isFault: boolean;
    faults: FaultReason[];
    allLandmarks: Point2D[] | null;
  } | null>(null);

  const [sourceMode, setSourceMode] = useState<VideoSourceMode>("camera");
  // getUserMedia is never called on mount: the camera only opens when the user asks for it.
  const [cameraOn, setCameraOn] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [frozen, setFrozen] = useState(false);
  const [localVideoName, setLocalVideoName] = useState<string | null>(null);
  const [presetMissing, setPresetMissing] = useState(false);
  const [modelLabel, setModelLabel] = useState("");
  const [liveBadge, setLiveBadge] = useState<LiveTelemetry>(DEFAULT_TELEMETRY);

  const propsRef = useRef({
    exercise,
    capAngleDeg,
    targetReps,
    view,
    preferredSide,
    isRecording,
    sourceMode,
    frozen,
    injectFault,
    onTelemetry,
    onKeyframeCaptured,
    onRepCaptured,
    onStatusChange,
    onSourceReady,
    cameraOn,
  });
  propsRef.current = {
    exercise,
    capAngleDeg,
    targetReps,
    view,
    preferredSide,
    isRecording,
    sourceMode,
    frozen,
    injectFault,
    onTelemetry,
    onKeyframeCaptured,
    onRepCaptured,
    onStatusChange,
    onSourceReady,
    cameraOn,
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const landmarkerRef = useRef<any>(null);
  const landmarkerStartedRef = useRef(false);
  const fsmRef = useRef<ExerciseFSM>(new ExerciseFSM({ exercise, capAngleDeg, view }));
  const voiceRef = useRef<VoiceCoach>(new VoiceCoach());
  const filtersRef = useRef({
    knee: new OneEuroFilter(1.2, 0.04, 1.0),
    slr: new OneEuroFilter(1.2, 0.04, 1.0),
    valgus: new OneEuroFilter(1.5, 0.02, 1.0),
  });
  const streamRef = useRef<MediaStream | null>(null);
  const localObjectUrlRef = useRef<string | null>(null);
  const capturedCountRef = useRef(0);
  const lastVideoTimeRef = useRef(-1);
  const lastFrameTimeRef = useRef(0);
  const syntheticClockRef = useRef(0);
  const uiThrottleRef = useRef(0);
  const lastTelemetrySigRef = useRef("");
  // Front-view standing offset, measured at the start of each session (see standingOffset).
  const calibRef = useRef<{ samples: number[]; frames: number; offset: number | null }>({ samples: [], frames: 0, offset: null });
  const outOfViewRef = useRef(false);

  const reportStatus = useCallback((msg: string) => {
    propsRef.current.onStatusChange?.(msg);
  }, []);

  const changeSourceMode = (mode: VideoSourceMode, keepLocalVideo = false) => {
    if (mode === "preset" && !keepLocalVideo && localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current);
      localObjectUrlRef.current = null;
      setLocalVideoName(null);
    }
    setSourceMode(mode);
    onSourceModeChange?.(mode);
  };

  useEffect(() => {
    fsmRef.current.updateConfig({ exercise, capAngleDeg, view });
    filtersRef.current.knee.reset();
    filtersRef.current.slr.reset();
    filtersRef.current.valgus.reset();
    calibRef.current = { samples: [], frames: 0, offset: null };
  }, [exercise, capAngleDeg, view]);

  useEffect(() => {
    fsmRef.current.resetSession();
    filtersRef.current.knee.reset();
    filtersRef.current.slr.reset();
    filtersRef.current.valgus.reset();
    capturedCountRef.current = 0;
    repTraceRef.current = [];
    repStartRef.current = 0;
    repIndexRef.current = 0;
    prevPhaseRef.current = "idle";
    lastLandmarksRef.current = null;
    lastOverlayRef.current = null;
    lastTelemetrySigRef.current = "";
    calibRef.current = { samples: [], frames: 0, offset: null };
    setLiveBadge(DEFAULT_TELEMETRY);
    propsRef.current.onTelemetry(DEFAULT_TELEMETRY);
  }, [sessionResetToken]);

  useEffect(() => {
    if (isRecording) {
      voiceRef.current.speakCue("session_start");
    } else {
      voiceRef.current.stop();
    }
  }, [isRecording]);

  useEffect(() => {
    setVoiceEnabled(isVoiceEnabled());
    const onMuteChange = () => setVoiceEnabled(isVoiceEnabled());
    window.addEventListener(VOICE_MUTE_EVENT, onMuteChange);
    return () => window.removeEventListener(VOICE_MUTE_EVENT, onMuteChange);
  }, []);

  const toggleVoice = () => {
    const next = !voiceEnabled;
    setVoiceEnabled(next);
    voiceRef.current.setEnabled(next);
  };

  // Lazy offline MediaPipe Pose Landmarker initialization (/vendor/wasm + full/lite model)
  // Only loads when a real camera or video source is actually requested (keeps /train first load & synthetic mode light).
  const needsMediaPipe = (sourceMode === "camera" && cameraOn) || (sourceMode === "preset" && !presetMissing);

  useEffect(() => {
    if (!needsMediaPipe || landmarkerRef.current || landmarkerStartedRef.current) return;
    landmarkerStartedRef.current = true;
    let cancelled = false;
    reportStatus("Loading offline MediaPipe 3D pose model...");
    async function initMediaPipe() {
      try {
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks("/vendor/wasm");

        // Prefer the full model (noticeably better joints than lite), fall back to lite, then to CPU.
        const models = [
          { path: "/vendor/pose_landmarker_full.task", name: "full" },
          { path: "/vendor/pose_landmarker_lite.task", name: "lite" },
        ];
        let landmarker: Awaited<ReturnType<typeof vision.PoseLandmarker.createFromOptions>> | null = null;
        let usedModel = "";
        for (const m of models) {
          for (const delegate of ["GPU", "CPU"] as const) {
            try {
              landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
                baseOptions: { modelAssetPath: m.path, delegate },
                runningMode: "VIDEO",
                numPoses: 1,
                // 0.6: filters background passers-by (team guide recommends 0.6-0.7); the low end so a
                // patient standing back for a full-leg view is not dropped. Confirm with a real camera.
                minPoseDetectionConfidence: 0.55,
                minPosePresenceConfidence: 0.55,
                minTrackingConfidence: 0.5,
              });
              usedModel = `${m.name} / ${delegate}`;
              break;
            } catch {
              landmarker = null;
            }
          }
          if (landmarker) break;
        }
        if (!landmarker) throw new Error("no pose model could be loaded");

        if (cancelled) {
          landmarker.close();
          landmarkerStartedRef.current = false;
          return;
        }
        setModelLabel(usedModel);
        landmarkerRef.current = landmarker;
        reportStatus("Pose model ready.");
      } catch (err) {
        landmarkerStartedRef.current = false;
        if (!cancelled) {
          reportStatus(
            `Model init failed (${err instanceof Error ? err.message : "error"}). Switch to Simulated mode if needed.`
          );
        }
      }
    }

    initMediaPipe();
    return () => {
      cancelled = true;
    };
  }, [needsMediaPipe, reportStatus]);

  useEffect(() => {
    return () => {
      if (landmarkerRef.current) {
        try {
          landmarkerRef.current.close();
        } catch {
          // ignore
        }
        landmarkerRef.current = null;
      }
      landmarkerStartedRef.current = false;
    };
  }, []);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  // Only depend on the preset clip path when actually in preset mode without a local file,
  // so changing exercise while using Live Camera never tears down or restarts the camera stream.
  const activePresetPath = sourceMode === "preset" && !localVideoName ? EXERCISES[exercise].presetVideoPath : null;

  useEffect(() => {
    let active = true;
    const video = videoRef.current;
    setPresetMissing(false);
    lastVideoTimeRef.current = -1;
    lastLandmarksRef.current = null;
    lastOverlayRef.current = null;

    async function attachSource() {
      if (!video) return;
      stopCameraStream();
      video.pause();
      video.srcObject = null;
      video.removeAttribute("src");

      if (sourceMode === "synthetic") {
        propsRef.current.onSourceReady?.(true);
        reportStatus("Simulated 3D Pose active (offline pitch fallback).");
        return;
      }

      if (sourceMode === "camera") {
        if (!cameraOn) {
          propsRef.current.onSourceReady?.(false);
          reportStatus("Camera is off. Press \"Enable camera\" when you are ready.");
          return;
        }
        try {
          // Higher capture resolution directly improves landmark precision (lite model was 640x480).
          const stream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 1280 },
              height: { ideal: 720 },
              facingMode: "user",
              frameRate: { ideal: 30, max: 30 },
            },
            audio: false,
          });
          if (!active) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          video.srcObject = stream;
          video.loop = false;
          await video.play();
          propsRef.current.onSourceReady?.(true);
          reportStatus("Camera ready. Click Start Session.");
        } catch (err) {
          propsRef.current.onSourceReady?.(false);
          setCameraOn(false);
          if (active) {
            reportStatus(
              `Camera unavailable (${err instanceof Error ? err.message : "permission"}). Use Preset Video or Simulated Pose.`
            );
          }
        }
        return;
      }

      if (sourceMode === "preset") {
        const src = localObjectUrlRef.current || activePresetPath || "";
        video.src = src;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        try {
          await video.play();
          propsRef.current.onSourceReady?.(true);
          reportStatus(
            localVideoName
              ? `Playing local video: ${localVideoName}`
              : `Playing preset video: ${activePresetPath}`
          );
        } catch {
          propsRef.current.onSourceReady?.(false);
          if (active) {
            setPresetMissing(true);
            reportStatus(
              `Preset file not found (${activePresetPath ?? localVideoName ?? "video"}). Load a local MP4 or switch to Simulated Pose.`
            );
          }
        }
      }
    }

    attachSource();
    return () => {
      active = false;
      stopCameraStream();
    };
  }, [sourceMode, cameraOn, activePresetPath, localVideoName, stopCameraStream, reportStatus]);

  useEffect(() => {
    return () => {
      if (localObjectUrlRef.current) URL.revokeObjectURL(localObjectUrlRef.current);
    };
  }, []);

  const handleLoadLocalVideo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (localObjectUrlRef.current) URL.revokeObjectURL(localObjectUrlRef.current);
    localObjectUrlRef.current = URL.createObjectURL(file);
    setLocalVideoName(file.name);
    setPresetMissing(false);
    changeSourceMode("preset", true);
  };

  const captureAnnotatedKeyframe = useCallback((reason: FaultReason, angleDeg: number) => {
    if (capturedCountRef.current >= 2) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const out = document.createElement("canvas");
    out.width = 480;
    out.height = 360;
    const g = out.getContext("2d");
    if (!g) return;

    g.drawImage(canvas, 0, 0, 480, 360);
    g.fillStyle = "rgba(220, 38, 38, 0.88)";
    g.fillRect(0, 326, 480, 34);
    g.fillStyle = "#ffffff";
    g.font = "600 13px system-ui, sans-serif";
    const label =
      reason === "knee_valgus"
        ? "KNEE VALGUS"
        : reason === "extension_lag"
          ? "EXTENSION LAG"
          : "OVER LIMIT";
    g.fillText(
      `${label} · ${Math.round(angleDeg)}° · ${EXERCISES[propsRef.current.exercise].shortName}`,
      12,
      348
    );

    const dataUrl = out.toDataURL("image/jpeg", 0.72);
    capturedCountRef.current += 1;
    propsRef.current.onKeyframeCaptured({
      dataUrl,
      reason,
      angleDeg: Math.round(angleDeg),
      timestampMs: Date.now(),
    });
  }, []);

  const loopActive =
    !frozen &&
    (sourceMode === "synthetic" ||
      (sourceMode === "camera" && cameraOn) ||
      (sourceMode === "preset" && !presetMissing));

  useEffect(() => {
    if (!loopActive) {
      lastFrameTimeRef.current = 0;
      // Clear canvas once when camera is turned off; keep frozen frame intact when frozen for MAE check.
      if (!frozen && sourceMode === "camera" && !cameraOn && canvasRef.current) {
        const ctx = canvasRef.current.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#0b0b0c";
          ctx.fillRect(0, 0, canvasRef.current.width || 640, canvasRef.current.height || 480);
        }
      }
      return;
    }

    let rafId = 0;

    const drawOverlay = (
      ctx: CanvasRenderingContext2D,
      W: number,
      H: number,
      mirror: boolean,
      bio: BiomechanicsFrame,
      primaryAngle: number,
      kneeAngle: number,
      isFault: boolean,
      faults: FaultReason[],
      ex: ExerciseId,
      allLandmarks: Point2D[] | null
    ) => {
      const toPx = (p: Point2D) => ({
        x: (mirror ? 1 - p.x : p.x) * W,
        y: p.y * H,
      });

      const sh = toPx(bio.joints2D.shoulder);
      const hp = toPx(bio.joints2D.hip);
      const kn = toPx(bio.joints2D.knee);
      const ak = toPx(bio.joints2D.ankle);
      const strokeColor = isFault ? "#ef4444" : "#22c55e";

      // Whole-body ghost: proves all 33 landmarks are being tracked, not just the measured joint.
      // Line widths scale with the frame, so the overlay looks the same on a 640px or 1280px feed.
      const k = W / 640;
      if (allLandmarks && allLandmarks.length >= 33) {
        ctx.save();
        ctx.lineWidth = Math.max(3, 4 * k);
        ctx.lineCap = "round";
        ctx.strokeStyle = isFault ? "rgba(239,68,68,0.45)" : "rgba(255,255,255,0.6)";
        ctx.beginPath();
        for (const [a, b] of BODY_CONNECTIONS) {
          const pa = allLandmarks[a];
          const pb = allLandmarks[b];
          if (!pa || !pb) continue;
          if ((pa.visibility ?? 1) < 0.35 || (pb.visibility ?? 1) < 0.35) continue;
          const va = toPx(pa);
          const vb = toPx(pb);
          ctx.moveTo(va.x, va.y);
          ctx.lineTo(vb.x, vb.y);
        }
        ctx.stroke();
        ctx.fillStyle = isFault ? "rgba(239,68,68,0.65)" : "rgba(255,255,255,0.75)";
        for (let i = 11; i < allLandmarks.length; i += 1) {
          const p = allLandmarks[i];
          if (!p || (p.visibility ?? 1) < 0.35) continue;
          const v = toPx(p);
          ctx.beginPath();
          ctx.arc(v.x, v.y, Math.max(3, 4 * k), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      if (ex === "slr") {
        ctx.moveTo(sh.x, sh.y);
        ctx.lineTo(hp.x, hp.y);
        ctx.lineTo(kn.x, kn.y);
        ctx.lineTo(ak.x, ak.y);
      } else {
        ctx.moveTo(hp.x, hp.y);
        ctx.lineTo(kn.x, kn.y);
        ctx.lineTo(ak.x, ak.y);
      }
      const chainW = Math.max(6, 9 * k);
      ctx.strokeStyle = "rgba(0,0,0,0.45)";   // halo: keeps the line readable on light clothing
      ctx.lineWidth = chainW + Math.max(4, 5 * k);
      ctx.stroke();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = chainW;
      ctx.stroke();

      ctx.fillStyle = strokeColor;
      const pts = ex === "slr" ? [sh, hp, kn, ak] : [hp, kn, ak];
      for (const pt of pts) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(7, 9 * k), 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = Math.max(2, 2 * k);
        ctx.strokeStyle = "rgba(0,0,0,0.45)";
        ctx.stroke();
      }

      const drawTag = (pt: { x: number; y: number }, text: string, bad: boolean) => {
        const fs = Math.max(15, 17 * k);
        ctx.font = `700 ${fs}px system-ui, sans-serif`;
        const tw = ctx.measureText(text).width;
        const padX = 8 * k;
        const chipH = fs * 1.7;
        const bx = Math.min(W - tw - 20, Math.max(8, pt.x + 12));
        const by = Math.min(H - chipH - 6, Math.max(10, pt.y - chipH * 0.65));
        ctx.fillStyle = bad ? "rgba(220, 38, 38, 0.92)" : "rgba(29, 29, 31, 0.86)";
        ctx.beginPath();
        ctx.roundRect(bx, by, tw + padX * 2, chipH, 6 * k);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, bx + padX, by + chipH * 0.72);
      };

      if (ex === "slr") {
        drawTag(hp, `Lift ${Math.round(primaryAngle)}°`, faults.includes("over_limit"));
        drawTag(kn, `Lag ${Math.round(kneeAngle)}°`, faults.includes("extension_lag"));
      } else {
        drawTag(kn, `${Math.round(primaryAngle)}°`, isFault);
      }

      ctx.restore();
    };

    const generateSyntheticPose = (
      tSec: number,
      ex: ExerciseId,
      faultOn: boolean
    ): BiomechanicsFrame => {
      const wave = 0.5 - 0.5 * Math.cos((tSec * Math.PI * 2) / 3.2);
      if (ex === "slr") {
        const slrDeg = 4 + wave * 38;
        const lagDeg = faultOn && wave > 0.35 ? 21 : 5 + wave * 3;
        const rad = (slrDeg * Math.PI) / 180;
        const lagRad = ((slrDeg - lagDeg) * Math.PI) / 180;
        const sh = { x: 0.22, y: 0.72 };
        const hp = { x: 0.48, y: 0.72 };
        const kn = { x: hp.x + Math.cos(rad) * 0.2, y: hp.y - Math.sin(rad) * 0.28 };
        const ak = { x: kn.x + Math.cos(lagRad) * 0.2, y: kn.y - Math.sin(lagRad) * 0.28 };
        return {
          side: "L",
          kneeFlexionDeg: lagDeg,
          slrElevationDeg: slrDeg,
          kneeFlexion2DDeg: lagDeg,
          slrElevation2DDeg: slrDeg,
          valgusRatio: 0,
          confidence: 0.98,
          usedWorldLandmarks: true,
          joints2D: { shoulder: sh, hip: hp, knee: kn, ankle: ak, oppositeHip: { x: 0.48, y: 0.75 } },
        };
      }
      if (ex === "mini_squat") {
        const flexDeg = 4 + wave * 38;
        const valgus = faultOn && wave > 0.4 ? 0.11 : 0.015;
        const drop = wave * 0.12;
        const hp = { x: 0.44, y: 0.38 + drop };
        const oppHip = { x: 0.56, y: 0.38 + drop };
        const kn = { x: 0.44 + (faultOn && wave > 0.4 ? 0.055 : 0.005), y: 0.62 + drop * 0.4 };
        const ak = { x: 0.44, y: 0.86 };
        return {
          side: "L",
          kneeFlexionDeg: flexDeg,
          slrElevationDeg: 0,
          kneeFlexion2DDeg: flexDeg,
          slrElevation2DDeg: 0,
          valgusRatio: valgus,
          confidence: 0.98,
          usedWorldLandmarks: true,
          joints2D: { shoulder: { x: 0.44, y: 0.2 }, hip: hp, knee: kn, ankle: ak, oppositeHip: oppHip },
        };
      }
      const flexDeg = 10 + wave * (faultOn ? 52 : 34);
      const bendRad = (flexDeg * Math.PI) / 180;
      const hp = { x: 0.36, y: 0.56 };
      const kn = { x: 0.58, y: 0.56 };
      const ak = { x: kn.x + Math.cos(bendRad) * 0.22, y: kn.y + Math.sin(bendRad) * 0.28 };
      return {
        side: "L",
        kneeFlexionDeg: flexDeg,
        slrElevationDeg: 0,
        kneeFlexion2DDeg: flexDeg,
        slrElevation2DDeg: 0,
        valgusRatio: 0,
        confidence: 0.98,
        usedWorldLandmarks: true,
        joints2D: { shoulder: { x: 0.36, y: 0.3 }, hip: hp, knee: kn, ankle: ak, oppositeHip: { x: 0.38, y: 0.58 } },
      };
    };

    const tick = () => {
      const p = propsRef.current;
      const canvas = canvasRef.current;
      const video = videoRef.current;

      if (canvas && !p.frozen) {
        const ctx = canvas.getContext("2d");
        const nowMs = performance.now();
        const dtSec = lastFrameTimeRef.current
          ? Math.min((nowMs - lastFrameTimeRef.current) / 1000, 0.2)
          : 1 / 30;
        lastFrameTimeRef.current = nowMs;

        if (ctx) {
          let bio: BiomechanicsFrame | null = null;
          const mirror = p.sourceMode === "camera";

          if (p.sourceMode === "camera" && !p.cameraOn) {
            ctx.fillStyle = "#0b0b0c";
            ctx.fillRect(0, 0, canvas.width || 640, canvas.height || 480);
          }

          if (p.sourceMode === "synthetic") {
            const W = 640;
            const H = 480;
            if (canvas.width !== W || canvas.height !== H) {
              canvas.width = W;
              canvas.height = H;
            }
            ctx.fillStyle = "#111113";
            ctx.fillRect(0, 0, W, H);
            ctx.strokeStyle = "rgba(255,255,255,0.06)";
            ctx.lineWidth = 1;
            for (let gx = 0; gx < W; gx += 40) {
              ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke();
            }
            for (let gy = 0; gy < H; gy += 40) {
              ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke();
            }
            syntheticClockRef.current += dtSec;
            bio = generateSyntheticPose(syntheticClockRef.current, p.exercise, p.injectFault);
          } else if (video && video.readyState >= 2 && video.videoWidth > 0) {
            const W = video.videoWidth;
            const H = video.videoHeight;
            if (canvas.width !== W || canvas.height !== H) {
              canvas.width = W;
              canvas.height = H;
            }
            ctx.save();
            if (mirror) {
              ctx.translate(W, 0);
              ctx.scale(-1, 1);
            }
            ctx.drawImage(video, 0, 0, W, H);
            ctx.restore();

            if (landmarkerRef.current && video.currentTime !== lastVideoTimeRef.current) {
              lastVideoTimeRef.current = video.currentTime;
              try {
                const res = landmarkerRef.current.detectForVideo(video, nowMs);
                if (res.landmarks && res.landmarks.length > 0) {
                  lastLandmarksRef.current = res.landmarks[0] as Point2D[];
                  const aspect = video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 4 / 3;
                  bio = extractBiomechanics(
                    res.landmarks[0],
                    res.worldLandmarks?.[0],
                    p.preferredSide,
                    aspect
                  );
                } else {
                  lastLandmarksRef.current = null;
                  lastOverlayRef.current = null;
                }
              } catch {
                // ignore loop timestamp jitter
              }
            } else if (lastOverlayRef.current) {
              // Redraw previous frame's skeleton on intermediate 60fps frames so overlay never flickers off
              const prev = lastOverlayRef.current;
              drawOverlay(
                ctx,
                canvas.width,
                canvas.height,
                mirror,
                prev.bio,
                prev.primaryAngle,
                prev.kneeAngle,
                prev.isFault,
                prev.faults,
                p.exercise,
                prev.allLandmarks
              );
            }
          }

          // drop non-finite frames: one NaN would stick in the One-Euro filter state and freeze rep counting
          if (
            bio &&
            ![
              bio.kneeFlexionDeg,
              bio.slrElevationDeg,
              bio.kneeFlexion2DDeg,
              bio.slrElevation2DDeg,
              bio.valgusRatio,
            ].every(Number.isFinite)
          ) {
            bio = null;
          }
          // Off-frame or unseen hip/knee/ankle are guesses: show a prompt, never count them or flag the cap.
          // Side-view seated poses often have slight chair/clothing occlusion at hip/ankle, so allow 0.4 visibility while still requiring in-frame coords.
          if (bio && p.sourceMode !== "synthetic") {
            const j = bio.joints2D;
            const minVis = p.view === "side" ? 0.4 : 0.5;
            const inView = legInView([j.hip, j.knee, j.ankle], minVis);
            if (inView !== !outOfViewRef.current) {
              outOfViewRef.current = !inView;
              reportStatus(inView ? "Leg in view — tracking." : "Step back: hip, knee and ankle must all be in view.");
            }
            if (!inView) {
              // Still draw whole-body ghost landmarks so the user can see tracking & adjust framing
              if (lastLandmarksRef.current && lastLandmarksRef.current.length >= 33) {
                const W = canvas.width;
                const H = canvas.height;
                const k = W / 640;
                ctx.save();
                ctx.lineWidth = Math.max(2, 3 * k);
                ctx.strokeStyle = "rgba(255,255,255,0.4)";
                ctx.beginPath();
                for (const [a, b] of BODY_CONNECTIONS) {
                  const pa = lastLandmarksRef.current[a];
                  const pb = lastLandmarksRef.current[b];
                  if (!pa || !pb || (pa.visibility ?? 1) < 0.3 || (pb.visibility ?? 1) < 0.3) continue;
                  const ax = (mirror ? 1 - pa.x : pa.x) * W;
                  const ay = pa.y * H;
                  const bx = (mirror ? 1 - pb.x : pb.x) * W;
                  const by = pb.y * H;
                  ctx.moveTo(ax, ay);
                  ctx.lineTo(bx, by);
                }
                ctx.stroke();
                ctx.restore();
              }
              lastOverlayRef.current = null;
              bio = null;
            }
          }
          if (bio) {
            const tSec = nowMs / 1000;
            // A limb flexing inside the image plane (side view) is measured exactly by 2D landmarks;
            // world-landmark depth is estimated from a single camera and adds noise there. For front
            // views the flexion happens towards the camera, so the 3D estimate is the only option.
            const use2D = p.view === "side";
            const flexMeasured = use2D ? bio.kneeFlexion2DDeg : bio.kneeFlexionDeg;
            // Front-view mini squat: remove the standing offset of the depth estimate (calibrated per session).
            const calibApplies = p.exercise === "mini_squat" && !use2D && p.sourceMode !== "synthetic";
            const cal = calibRef.current;
            const calibrating = calibApplies && p.isRecording && cal.offset === null;
            if (calibrating) {
              cal.frames += 1;
              cal.samples.push(flexMeasured);
              if (cal.samples.length > CALIB.FRAMES) cal.samples.shift();
              const off = standingOffset(cal.samples);
              if (off !== null) {
                cal.offset = off;
                reportStatus(`Calibrated: ${Math.round(off)}° standing offset removed. Start your squats.`);
              } else if (cal.frames > CALIB.TIMEOUT_FRAMES) {
                cal.offset = 0;
                reportStatus("Could not calibrate (stand still with straight knees at the start). Angles may read high.");
              } else if (cal.frames === 1) {
                reportStatus("Calibrating: stand tall with straight knees for 1 second…");
              }
            }
            const flexRaw = calibApplies ? Math.max(0, flexMeasured - (cal.offset ?? 0)) : flexMeasured;
            const slrRaw = use2D ? bio.slrElevation2DDeg : bio.slrElevationDeg;
            const rawPrimary = p.exercise === "slr" ? slrRaw : flexRaw;
            const smoothKnee = filtersRef.current.knee.filter(flexRaw, tSec);
            const smoothSlr = filtersRef.current.slr.filter(slrRaw, tSec);
            const smoothValgus = filtersRef.current.valgus.filter(bio.valgusRatio, tSec);
            // Low-visibility frames still draw, but must never advance rep counters.
            const confident = bio.confidence >= 0.45;

            const stepRes = fsmRef.current.step(
              {
                kneeFlexionDeg: smoothKnee,
                slrElevationDeg: smoothSlr,
                valgusRatio: smoothValgus,
                dtSec,
              },
              p.isRecording && confident && !calibrating
            );

            const allLm = p.sourceMode === "synthetic" ? null : lastLandmarksRef.current;
            lastOverlayRef.current = {
              bio,
              primaryAngle: stepRes.primaryAngleDeg,
              kneeAngle: smoothKnee,
              isFault: stepRes.isFault,
              faults: stepRes.activeFaults,
              allLandmarks: allLm,
            };
            drawOverlay(
              ctx,
              canvas.width,
              canvas.height,
              mirror,
              bio,
              stepRes.primaryAngleDeg,
              smoothKnee,
              stepRes.isFault,
              stepRes.activeFaults,
              p.exercise,
              allLm
            );

            if (p.isRecording) {
              if (stepRes.newFaultEvent) {
                voiceRef.current.speakCue(stepRes.newFaultEvent);
                captureAnnotatedKeyframe(stepRes.newFaultEvent, stepRes.primaryAngleDeg);
              } else if (stepRes.activeFaults.length > 0) {
                voiceRef.current.speakCue(stepRes.activeFaults[0]);
              } else if (stepRes.repCompleted) {
                voiceRef.current.speakCue("rep_done");
              }

              // Trace the rep so it can be compared against the reference template on completion.
              if (prevPhaseRef.current === "idle" && stepRes.phase !== "idle") {
                repStartRef.current = nowMs;
                repTraceRef.current = [];
              }
              repTraceRef.current.push({ t: nowMs, a: stepRes.primaryAngleDeg });
              if (repTraceRef.current.length > 2400) {
                repTraceRef.current.splice(0, repTraceRef.current.length - 2400);
              }
              if (stepRes.repCompleted) {
                const start = repStartRef.current || repTraceRef.current[0]?.t || nowMs;
                const samples = repTraceRef.current.filter((x) => x.t >= start);
                if (samples.length >= 5) {
                  const t0 = samples[0].t;
                  const t1 = samples[samples.length - 1].t;
                  const span = Math.max(1, t1 - t0);
                  repIndexRef.current += 1;
                  p.onRepCaptured?.({
                    index: repIndexRef.current,
                    durationSec: span / 1000,
                    peak: Math.max(...samples.map((x) => x.a)),
                    trace: samples.map((x) => ({ phase: (x.t - t0) / span, angle: x.a })),
                  });
                }
                repStartRef.current = 0;
                repTraceRef.current = [];
              }
            }
            prevPhaseRef.current = stepRes.phase;

            if (nowMs - uiThrottleRef.current > 100 || stepRes.repCompleted || stepRes.newFaultEvent) {
              uiThrottleRef.current = nowMs;
              const c = fsmRef.current.counters;
              const sig = [
                stepRes.primaryAngleDeg.toFixed(1),
                rawPrimary.toFixed(1),
                c.reps,
                Math.round(c.maxPrimaryAngle),
                c.valgusEvents,
                c.extensionLagEvents,
                c.overLimitEvents,
                stepRes.isFault ? 1 : 0,
                stepRes.phase,
                lastLandmarksRef.current?.length ?? 0,
                use2D ? "2D" : "3D",
                bio.side,
              ].join("|");

              if (sig !== lastTelemetrySigRef.current || stepRes.repCompleted || stepRes.newFaultEvent) {
                lastTelemetrySigRef.current = sig;
                const telemetry: LiveTelemetry = {
                  primaryAngleDeg: stepRes.primaryAngleDeg,
                  rawPrimaryAngleDeg: rawPrimary,
                  secondaryValue: stepRes.secondaryValue,
                  kneeFlexionDeg: smoothKnee,
                  slrElevationDeg: smoothSlr,
                  valgusRatio: smoothValgus,
                  phase: stepRes.phase,
                  isFault: stepRes.isFault,
                  activeFaults: stepRes.activeFaults,
                  cueText: stepRes.cueText,
                  usedWorldLandmarks: bio.usedWorldLandmarks,
                  landmarkCount: lastLandmarksRef.current?.length ?? 0,
                  angleSource: use2D ? "2D" : "3D",
                  confidence: bio.confidence,
                  detectedSide: bio.side,
                  counters: {
                    ...c,
                    holdsSec: [...c.holdsSec],
                  },
                };
                setLiveBadge(telemetry);
                p.onTelemetry(telemetry);
              }
            }
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [captureAnnotatedKeyframe, loopActive, frozen, sourceMode, cameraOn]);

  return (
    <div className="space-y-2.5">
      {/* Compact Source & Utility Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-[8px] bg-white p-1 border border-[#ddd] text-[12px]">
          {(
            [
              ["camera", "Live Camera"],
              ["preset", "Preset Video"],
              ["synthetic", "Simulated Pose"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => changeSourceMode(mode)}
              className={`px-2.5 py-1 rounded-[6px] font-medium transition-colors ${
                sourceMode === mode
                  ? "bg-[#1d1d1f] text-white"
                  : "text-[#555] hover:text-[#1d1d1f]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {sourceMode === "camera" && (
            <button
              type="button"
              onClick={() => setCameraOn((on) => !on)}
              className={
                cameraOn
                  ? "kp-btn-ghost !py-1 !px-2.5 !text-[12px]"
                  : "kp-btn !py-1 !px-2.5 !text-[12px]"
              }
            >
              {cameraOn ? "Stop camera" : "Enable camera"}
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/webm,video/*"
            onChange={handleLoadLocalVideo}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="kp-btn-ghost !py-1 !px-2.5 !text-[12px]"
          >
            Load MP4
          </button>
          <button
            type="button"
            onClick={() => setFrozen((f) => !f)}
            title="Freeze frame to compare 3D angle against phone goniometer (MAE)"
            className={`kp-btn-ghost !py-1 !px-2.5 !text-[12px] ${
              frozen ? "!border-[#d97706] !text-[#b45309] !bg-[#fffbeb]" : ""
            }`}
          >
            {frozen ? "Resume" : "Freeze (MAE)"}
          </button>
          <button
            type="button"
            onClick={toggleVoice}
            className="kp-btn-ghost !py-1 !px-2.5 !text-[12px]"
          >
            {voiceEnabled ? "Voice: On" : "Voice: Off"}
          </button>
        </div>
      </div>

      {/* Stage matching web/style.css .stage */}
      <div className="relative bg-black rounded-[12px] overflow-hidden aspect-[4/3]">
        <video ref={videoRef} playsInline muted className="hidden" />
        <canvas ref={canvasRef} className="w-full h-full object-contain block" />

        {sourceMode === "camera" && !cameraOn && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/90 p-6 text-center text-white">
            <p className="m-0 text-[15px] font-semibold">Camera is off</p>
            <p className="m-0 max-w-sm text-[12px] leading-relaxed text-white/70">
              The camera only turns on when you press the button. Video never leaves this browser — only
              joint angles are processed.
            </p>
            <button
              type="button"
              onClick={() => setCameraOn(true)}
              className="rounded-[8px] bg-white px-4 py-2 text-[13px] font-semibold text-[#1d1d1f]"
            >
              Enable camera
            </button>
          </div>
        )}

        {/* Alert Banner matching web/style.css .alert */}
        {liveBadge.isFault && (
          <div className="pointer-events-none absolute left-0 right-0 top-0 py-2.5 px-3 text-center text-white bg-[rgba(220,38,38,0.85)] font-semibold text-[14px]">
            {liveBadge.cueText}
          </div>
        )}

        {/* Subtle Bottom-Left 3D Engine Pill */}
        <div className="pointer-events-none absolute left-3 bottom-3 rounded-[6px] bg-black/65 px-2.5 py-1 text-[11px] text-white/90">
          {sourceMode === "synthetic"
            ? "simulated pose · no landmarks"
            : liveBadge.landmarkCount > 0
              ? `${liveBadge.usedWorldLandmarks ? "3D world_landmarks" : "2D"} · ${liveBadge.landmarkCount} pts tracked`
              : "no pose detected"}{" "}
          {liveBadge.landmarkCount > 0
            ? ` · ${liveBadge.angleSource} angle · One-Euro · Side ${liveBadge.detectedSide} · Cap ${capAngleDeg}°`
            : " · One-Euro"}
          {sourceMode === "camera" && modelLabel ? ` · ${modelLabel}` : ""}
        </div>

        {/* Positioning hint once the camera is live (the "Camera is off" panel covers the earlier state).
            A slim top banner, so it never covers the person in frame. */}
        {sourceMode === "camera" && cameraOn && !isRecording && !liveBadge.isFault && (
          <div className="pointer-events-none absolute inset-x-0 top-0 bg-black/55 px-4 py-2 text-center text-[13px] text-white">
            Stand back so your whole leg is in view, then press <b>Start Session</b>.
          </div>
        )}

        {/* Preset Video Missing Helper */}
        {presetMissing && sourceMode === "preset" && (
          <div className="absolute inset-0 bg-black/85 text-white flex flex-col items-center justify-center p-6 text-center">
            <p className="font-semibold text-[15px] m-0">Preset video not found yet</p>
            <p className="text-[13px] text-white/75 mt-1.5 max-w-md">
              Place Member C&apos;s clip at <code>frontend/public{EXERCISES[exercise].presetVideoPath}</code>,
              load a local MP4 now, or switch to Simulated Pose.
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 rounded-[8px] bg-white text-[#1d1d1f] text-[13px] font-medium"
              >
                Load Local MP4
              </button>
              <button
                type="button"
                onClick={() => changeSourceMode("synthetic")}
                className="px-3.5 py-2 rounded-[8px] border border-white/30 text-white text-[13px] font-medium"
              >
                Use Simulated Pose
              </button>
            </div>
          </div>
        )}
      </div>

      {/* MAE Frozen Comparison Readout */}
      {frozen && (
        <div className="kp-card p-3 border-l-4 border-[#d97706] text-[13px] flex flex-wrap items-center justify-between gap-2">
          <span>
            <b>Frozen for Goniometer MAE Check:</b> Filtered {liveBadge.angleSource} ={" "}
            <b>{liveBadge.primaryAngleDeg.toFixed(1)}°</b> · Raw {liveBadge.angleSource} ={" "}
            {liveBadge.rawPrimaryAngleDeg.toFixed(1)}°
          </span>
          <span className="text-[#86868b]">Compare against smartphone goniometer reading</span>
        </div>
      )}
    </div>
  );
}
