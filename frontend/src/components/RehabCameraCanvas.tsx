"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EXERCISES } from "@/lib/exercises";
import { ExerciseFSM, FaultReason, SessionCounters } from "@/lib/exerciseFsm";
import { OneEuroFilter } from "@/lib/oneEuroFilter";
import { BiomechanicsFrame, extractBiomechanics, Point2D } from "@/lib/poseMath";
import { CameraView, ErrorKeyframe, ExerciseId, TargetSide } from "@/lib/types";
import { VoiceCoach } from "@/lib/voiceCoach";

export type VideoSourceMode = "camera" | "preset" | "synthetic";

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
  onStatusChange?: (msg: string) => void;
  onSourceModeChange?: (mode: VideoSourceMode) => void;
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
  onStatusChange,
  onSourceModeChange,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceMode, setSourceMode] = useState<VideoSourceMode>("camera");
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [frozen, setFrozen] = useState(false);
  const [localVideoName, setLocalVideoName] = useState<string | null>(null);
  const [presetMissing, setPresetMissing] = useState(false);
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
    onStatusChange,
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
    onStatusChange,
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const landmarkerRef = useRef<any>(null);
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

  const reportStatus = useCallback((msg: string) => {
    propsRef.current.onStatusChange?.(msg);
  }, []);

  const changeSourceMode = (mode: VideoSourceMode) => {
    setSourceMode(mode);
    onSourceModeChange?.(mode);
  };

  useEffect(() => {
    fsmRef.current.updateConfig({ exercise, capAngleDeg, view });
    filtersRef.current.knee.reset();
    filtersRef.current.slr.reset();
    filtersRef.current.valgus.reset();
  }, [exercise, capAngleDeg, view]);

  useEffect(() => {
    fsmRef.current.resetSession();
    filtersRef.current.knee.reset();
    filtersRef.current.slr.reset();
    filtersRef.current.valgus.reset();
    capturedCountRef.current = 0;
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

  const toggleVoice = () => {
    const next = !voiceEnabled;
    setVoiceEnabled(next);
    voiceRef.current.setEnabled(next);
  };

  // Offline MediaPipe Pose Landmarker initialization (/vendor/wasm + /vendor/pose_landmarker_lite.task)
  useEffect(() => {
    let cancelled = false;
    reportStatus("Loading offline MediaPipe 3D pose model...");
    async function initMediaPipe() {
      try {
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks("/vendor/wasm");

        let landmarker;
        try {
          landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: "/vendor/pose_landmarker_lite.task",
              delegate: "GPU",
            },
            runningMode: "VIDEO",
            numPoses: 1,
            minPoseDetectionConfidence: 0.55,
            minPosePresenceConfidence: 0.55,
            minTrackingConfidence: 0.55,
          });
        } catch {
          landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: "/vendor/pose_landmarker_lite.task",
              delegate: "CPU",
            },
            runningMode: "VIDEO",
            numPoses: 1,
            minPoseDetectionConfidence: 0.55,
            minPosePresenceConfidence: 0.55,
            minTrackingConfidence: 0.55,
          });
        }

        if (cancelled) {
          landmarker.close();
          return;
        }
        landmarkerRef.current = landmarker;
        reportStatus("Ready. Click Start Session.");
      } catch (err) {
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
      if (landmarkerRef.current) {
        try {
          landmarkerRef.current.close();
        } catch {
          // ignore
        }
        landmarkerRef.current = null;
      }
    };
  }, [reportStatus]);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const video = videoRef.current;
    setPresetMissing(false);
    lastVideoTimeRef.current = -1;

    async function attachSource() {
      if (!video) return;
      stopCameraStream();
      video.pause();
      video.srcObject = null;
      video.removeAttribute("src");

      if (sourceMode === "synthetic") {
        reportStatus("Simulated 3D Pose active (offline pitch fallback).");
        return;
      }

      if (sourceMode === "camera") {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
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
          reportStatus("Camera ready. Click Start Session.");
        } catch (err) {
          if (active) {
            reportStatus(
              `Camera unavailable (${err instanceof Error ? err.message : "permission"}). Use Preset Video or Simulated Pose.`
            );
          }
        }
        return;
      }

      if (sourceMode === "preset") {
        const src = localObjectUrlRef.current || EXERCISES[exercise].presetVideoPath;
        video.src = src;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        try {
          await video.play();
          reportStatus(
            localVideoName
              ? `Playing local video: ${localVideoName}`
              : `Playing preset video: ${EXERCISES[exercise].presetVideoPath}`
          );
        } catch {
          if (active) {
            setPresetMissing(true);
            reportStatus(
              `Preset file not found (${EXERCISES[exercise].presetVideoPath}). Load a local MP4 or switch to Simulated Pose.`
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
  }, [sourceMode, exercise, localVideoName, stopCameraStream, reportStatus]);

  useEffect(() => {
    return () => {
      if (localObjectUrlRef.current) URL.revokeObjectURL(localObjectUrlRef.current);
    };
  }, []);

  const handleLoadLocalVideo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localObjectUrlRef.current) URL.revokeObjectURL(localObjectUrlRef.current);
    localObjectUrlRef.current = URL.createObjectURL(file);
    setLocalVideoName(file.name);
    setPresetMissing(false);
    changeSourceMode("preset");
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

  useEffect(() => {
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
      ex: ExerciseId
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

      ctx.save();
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = strokeColor;
      ctx.fillStyle = strokeColor;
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
      ctx.stroke();

      const pts = ex === "slr" ? [sh, hp, kn, ak] : [hp, kn, ak];
      for (const pt of pts) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
        ctx.fill();
      }

      const drawTag = (pt: { x: number; y: number }, text: string, bad: boolean) => {
        ctx.font = "600 15px system-ui, sans-serif";
        const tw = ctx.measureText(text).width;
        const bx = Math.min(W - tw - 20, Math.max(8, pt.x + 12));
        const by = Math.min(H - 34, Math.max(10, pt.y - 14));
        ctx.fillStyle = bad ? "rgba(220, 38, 38, 0.9)" : "rgba(29, 29, 31, 0.82)";
        ctx.beginPath();
        ctx.roundRect(bx, by, tw + 14, 26, 6);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, bx + 7, by + 18);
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
                  bio = extractBiomechanics(
                    res.landmarks[0],
                    res.worldLandmarks?.[0],
                    p.preferredSide
                  );
                }
              } catch {
                // ignore loop timestamp jitter
              }
            }
          }

          // drop non-finite frames: one NaN would stick in the One-Euro filter state and freeze rep counting
          if (bio && ![bio.kneeFlexionDeg, bio.slrElevationDeg, bio.valgusRatio].every(Number.isFinite)) {
            bio = null;
          }
          if (bio) {
            const tSec = nowMs / 1000;
            const rawPrimary = p.exercise === "slr" ? bio.slrElevationDeg : bio.kneeFlexionDeg;
            const smoothKnee = filtersRef.current.knee.filter(bio.kneeFlexionDeg, tSec);
            const smoothSlr = filtersRef.current.slr.filter(bio.slrElevationDeg, tSec);
            const smoothValgus = filtersRef.current.valgus.filter(bio.valgusRatio, tSec);

            const stepRes = fsmRef.current.step(
              {
                kneeFlexionDeg: smoothKnee,
                slrElevationDeg: smoothSlr,
                valgusRatio: smoothValgus,
                dtSec,
              },
              p.isRecording
            );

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
              p.exercise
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
            }

            if (nowMs - uiThrottleRef.current > 65 || stepRes.repCompleted || stepRes.newFaultEvent) {
              uiThrottleRef.current = nowMs;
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
                detectedSide: bio.side,
                counters: {
                  ...fsmRef.current.counters,
                  holdsSec: [...fsmRef.current.counters.holdsSec],
                },
              };
              setLiveBadge(telemetry);
              p.onTelemetry(telemetry);
            }
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [captureAnnotatedKeyframe]);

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

        {/* Alert Banner matching web/style.css .alert */}
        {liveBadge.isFault && (
          <div className="pointer-events-none absolute left-0 right-0 top-0 py-2.5 px-3 text-center text-white bg-[rgba(220,38,38,0.85)] font-semibold text-[14px]">
            {liveBadge.cueText}
          </div>
        )}

        {/* Subtle Bottom-Left 3D Engine Pill */}
        <div className="pointer-events-none absolute left-3 bottom-3 rounded-[6px] bg-black/65 px-2.5 py-1 text-[11px] text-white/90">
          {liveBadge.usedWorldLandmarks ? "3D world_landmarks" : "2D"} · One-Euro · Side{" "}
          {liveBadge.detectedSide} · Cap {capAngleDeg}°
        </div>

        {/* Idle hint: a black box with no words is the first thing a patient sees */}
        {sourceMode === "camera" && !isRecording && (
          <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 px-6 text-center text-white">
            <p className="m-0 text-[16px] font-semibold">Stand back so your whole leg is in view</p>
            <p className="m-0 mt-1 text-[13px] text-white/75">
              Then press Start Session. Video is analysed on this device and never uploaded.
            </p>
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
            <b>Frozen for Goniometer MAE Check:</b> Filtered 3D ={" "}
            <b>{liveBadge.primaryAngleDeg.toFixed(1)}°</b> · Raw 3D ={" "}
            {liveBadge.rawPrimaryAngleDeg.toFixed(1)}°
          </span>
          <span className="text-[#86868b]">Compare against smartphone goniometer reading</span>
        </div>
      )}
    </div>
  );
}
