"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Film,
  Pause,
  Play,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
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
  sessionResetToken: number;
  onTelemetry: (t: LiveTelemetry) => void;
  onKeyframeCaptured: (kf: ErrorKeyframe) => void;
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
  cueText: "Position yourself in frame to begin",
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
  sessionResetToken,
  onTelemetry,
  onKeyframeCaptured,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceMode, setSourceMode] = useState<VideoSourceMode>("camera");
  const [modelStatus, setModelStatus] = useState<"loading" | "ready" | "error">("loading");
  const [statusMessage, setStatusMessage] = useState("Loading offline MediaPipe Pose Landmarker...");
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [frozen, setFrozen] = useState(false);
  const [injectFault, setInjectFault] = useState(false);
  const [localVideoName, setLocalVideoName] = useState<string | null>(null);
  const [presetMissing, setPresetMissing] = useState(false);
  const [liveBadge, setLiveBadge] = useState<LiveTelemetry>(DEFAULT_TELEMETRY);

  // Refs synced with latest props/state for 60fps rAF loop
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

  // Keep FSM config synced
  useEffect(() => {
    fsmRef.current.updateConfig({ exercise, capAngleDeg, view });
    filtersRef.current.knee.reset();
    filtersRef.current.slr.reset();
    filtersRef.current.valgus.reset();
  }, [exercise, capAngleDeg, view]);

  // Reset counters & keyframes on new session
  useEffect(() => {
    fsmRef.current.resetSession();
    filtersRef.current.knee.reset();
    filtersRef.current.slr.reset();
    filtersRef.current.valgus.reset();
    capturedCountRef.current = 0;
    setLiveBadge(DEFAULT_TELEMETRY);
    propsRef.current.onTelemetry(DEFAULT_TELEMETRY);
  }, [sessionResetToken]);

  // Voice cue on recording start/stop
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

  // Load MediaPipe Pose Landmarker from offline /vendor assets
  useEffect(() => {
    let cancelled = false;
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
          // Graceful CPU fallback when GPU WebGL delegate is unavailable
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
        setModelStatus("ready");
        setStatusMessage("Offline MediaPipe 3D Pose Landmarker ready.");
      } catch (err) {
        if (!cancelled) {
          setModelStatus("error");
          setStatusMessage(
            `Vision init failed (${err instanceof Error ? err.message : "unknown"}). You can still use Simulated Pose Demo.`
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
          // ignore cleanup error
        }
        landmarkerRef.current = null;
      }
    };
  }, []);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  // Switch between Live Camera, Preset Video, and Synthetic Demo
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
        setStatusMessage("Simulated 3D Pose mode active (zero-risk pitch fallback).");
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
          setStatusMessage("Live Camera active · 3D World Landmarks + One-Euro Filter");
        } catch (err) {
          if (active) {
            setStatusMessage(
              `Camera unavailable (${err instanceof Error ? err.message : "permission denied"}). Switch to Preset Video or Simulated Pose.`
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
          setStatusMessage(
            localVideoName
              ? `Playing local test video: ${localVideoName}`
              : `Playing preset video: ${EXERCISES[exercise].presetVideoPath}`
          );
        } catch {
          if (active) {
            setPresetMissing(true);
            setStatusMessage(
              `Preset file ${EXERCISES[exercise].presetVideoPath} not found yet. Load a local MP4 or use Simulated Pose.`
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
  }, [sourceMode, exercise, localVideoName, stopCameraStream]);

  // Cleanup local object URL on unmount
  useEffect(() => {
    return () => {
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
      }
    };
  }, []);

  const handleLoadLocalVideo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current);
    }
    localObjectUrlRef.current = URL.createObjectURL(file);
    setLocalVideoName(file.name);
    setPresetMissing(false);
    setSourceMode("preset");
  };

  // Capture annotated 480x360 JPEG keyframe when knee_valgus / extension_lag / over_limit fires
  const captureAnnotatedKeyframe = useCallback(
    (reason: FaultReason, angleDeg: number) => {
      if (capturedCountRef.current >= 2) return;
      const canvas = canvasRef.current;
      if (!canvas) return;

      const out = document.createElement("canvas");
      out.width = 480;
      out.height = 360;
      const g = out.getContext("2d");
      if (!g) return;

      g.drawImage(canvas, 0, 0, 480, 360);

      // Stamp fault diagnostic banner at bottom of keyframe
      g.fillStyle = "rgba(190, 18, 60, 0.9)";
      g.fillRect(0, 324, 480, 36);
      g.fillStyle = "#ffffff";
      g.font = "bold 14px system-ui, sans-serif";
      const label =
        reason === "knee_valgus"
          ? "FAULT: KNEE VALGUS"
          : reason === "extension_lag"
            ? "FAULT: EXTENSION LAG"
            : "FAULT: OVER PHASE CAP";
      g.fillText(`${label} · ${Math.round(angleDeg)}° · ${EXERCISES[propsRef.current.exercise].shortName}`, 12, 347);

      const dataUrl = out.toDataURL("image/jpeg", 0.72);
      capturedCountRef.current += 1;
      propsRef.current.onKeyframeCaptured({
        dataUrl,
        reason,
        angleDeg: Math.round(angleDeg),
        timestampMs: Date.now(),
      });
    },
    []
  );

  // Main 60fps CV + Canvas render loop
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

      const strokeColor = isFault ? "#ef4444" : "#10b981";

      // Draw skeletal chain
      ctx.save();
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = strokeColor;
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

      // Draw joints
      const pts = ex === "slr" ? [sh, hp, kn, ak] : [hp, kn, ak];
      for (const pt of pts) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
        ctx.fillStyle = strokeColor;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      }

      // Draw crisp upright angle badge next to primary joint (never mirrored!)
      const drawAngleTag = (pt: { x: number; y: number }, text: string, danger: boolean) => {
        ctx.font = "bold 16px ui-monospace, SFMono-Regular, monospace";
        const padX = 8;
        const tw = ctx.measureText(text).width;
        const bx = Math.min(W - tw - padX * 2 - 8, Math.max(8, pt.x + 14));
        const by = Math.min(H - 36, Math.max(12, pt.y - 16));
        ctx.fillStyle = danger ? "rgba(220, 38, 38, 0.92)" : "rgba(15, 23, 42, 0.86)";
        ctx.beginPath();
        ctx.roundRect(bx, by, tw + padX * 2, 28, 7);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, bx + padX, by + 19);
      };

      if (ex === "slr") {
        drawAngleTag(hp, `Lift ${Math.round(primaryAngle)}°`, faults.includes("over_limit"));
        drawAngleTag(kn, `Lag ${Math.round(kneeAngle)}°`, faults.includes("extension_lag"));
      } else {
        drawAngleTag(kn, `${Math.round(primaryAngle)}°`, isFault);
      }

      ctx.restore();
    };

    const generateSyntheticPose = (
      tSec: number,
      ex: ExerciseId,
      faultOn: boolean
    ): BiomechanicsFrame => {
      // Smooth sinusoidal cycle (~3.2s per rep)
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

      // seated_flexion
      const flexDeg = 10 + wave * (faultOn ? 52 : 34);
      const bendRad = (flexDeg * Math.PI) / 180;
      const hp = { x: 0.36, y: 0.56 };
      const kn = { x: 0.58, y: 0.56 };
      const ak = {
        x: kn.x + Math.cos(bendRad) * 0.22,
        y: kn.y + Math.sin(bendRad) * 0.28,
      };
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
            // Clinical studio grid background
            ctx.fillStyle = "#0f172a";
            ctx.fillRect(0, 0, W, H);
            ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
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

            // Draw video frame (mirrored only for Live Camera)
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
                // Skip transient video timestamp error during loop wrap
              }
            }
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

            // Audio coaching & keyframe capture on faults / completed reps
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

            // Throttle React state updates to ~15 Hz while keeping canvas at 60fps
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
    <div className="space-y-3">
      {/* Mode Switcher Bar (Pitch Anti-Failure Core) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-2.5 shadow-sm">
        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setSourceMode("camera")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-colors ${
              sourceMode === "camera"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Camera className="h-3.5 w-3.5" />
            Live Camera
          </button>
          <button
            type="button"
            onClick={() => setSourceMode("preset")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-colors ${
              sourceMode === "preset"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Film className="h-3.5 w-3.5" />
            Preset Test Video
          </button>
          <button
            type="button"
            onClick={() => setSourceMode("synthetic")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-colors ${
              sourceMode === "synthetic"
                ? "bg-teal-600 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Simulated Pose
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <Upload className="h-3.5 w-3.5" />
            Load Local Video
          </button>

          <button
            type="button"
            onClick={() => setFrozen((f) => !f)}
            title="Freeze canvas to compare 3D angle against a phone goniometer app (MAE QA)"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              frozen
                ? "border-amber-300 bg-amber-50 text-amber-800"
                : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
            }`}
          >
            {frozen ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {frozen ? "Resume" : "Freeze (MAE)"}
          </button>

          <button
            type="button"
            onClick={toggleVoice}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              voiceEnabled
                ? "border-teal-200 bg-teal-50 text-teal-800"
                : "border-slate-200 bg-slate-50 text-slate-500"
            }`}
          >
            {voiceEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {voiceEnabled ? "Voice On" : "Muted"}
          </button>
        </div>
      </div>

      {/* Synthetic Fault Injector (visible in Simulated Pose mode for live demos) */}
      {sourceMode === "synthetic" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2 text-xs text-teal-950">
          <span>
            <b>Pitch Backup Active:</b> Driving real One-Euro Filter + {EXERCISES[exercise].shortName} FSM without webcam.
          </span>
          <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={injectFault}
              onChange={(e) => setInjectFault(e.target.checked)}
              className="rounded border-teal-400 text-rose-600 focus:ring-rose-500"
            />
            Inject Biomechanical Fault ({exercise === "slr" ? "Extension Lag" : exercise === "mini_squat" ? "Knee Valgus" : "Over Cap"})
          </label>
        </div>
      )}

      {/* Video + Canvas Viewport */}
      <div className="relative overflow-hidden rounded-2xl bg-slate-950 aspect-[4/3] shadow-md border border-slate-800">
        <video ref={videoRef} playsInline muted className="hidden" />
        <canvas ref={canvasRef} className="w-full h-full object-contain" />

        {/* Top HUD overlay */}
        <div className="pointer-events-none absolute top-3 left-3 right-3 flex items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-lg bg-slate-900/80 backdrop-blur px-2.5 py-1 text-[11px] font-semibold text-white border border-white/10">
              {liveBadge.usedWorldLandmarks ? "3D world_landmarks" : "2D fallback"} · One-Euro Filter
            </span>
            <span className="rounded-lg bg-slate-900/80 backdrop-blur px-2.5 py-1 text-[11px] font-medium text-teal-300 border border-white/10">
              Side: {liveBadge.detectedSide === "L" ? "Left" : "Right"} · Cap {capAngleDeg}°
            </span>
          </div>
          {isRecording && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-600/90 px-3 py-1 text-xs font-bold text-white shadow">
              <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
              TRACKING · {liveBadge.counters.reps}/{targetReps}
            </span>
          )}
        </div>

        {/* Fault Alert Banner */}
        {liveBadge.isFault && (
          <div className="pointer-events-none absolute bottom-12 left-4 right-4 flex items-center justify-center">
            <div className="inline-flex items-center gap-2 rounded-xl bg-rose-600/95 px-4 py-2 text-sm font-bold text-white shadow-lg">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{liveBadge.cueText}</span>
            </div>
          </div>
        )}

        {/* Preset Missing Helper Overlay */}
        {presetMissing && sourceMode === "preset" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/85 p-6 text-center text-white">
            <Film className="h-10 w-10 text-teal-400 mb-3" />
            <h3 className="text-base font-bold">Preset Video Not Added Yet</h3>
            <p className="mt-1 max-w-md text-xs text-slate-300 leading-relaxed">
              Drop Member C&apos;s MP4 into <code className="text-teal-300">frontend/public{EXERCISES[exercise].presetVideoPath}</code>, load a local video file now, or switch to Simulated Pose for an instant zero-setup demo.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-xl bg-white px-4 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-100"
              >
                Load Local MP4
              </button>
              <button
                type="button"
                onClick={() => setSourceMode("synthetic")}
                className="rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500"
              >
                Switch to Simulated Pose
              </button>
            </div>
          </div>
        )}

        {/* Bottom Status Strip */}
        <div className="pointer-events-none absolute bottom-0 inset-x-0 bg-gradient-to-t from-slate-950/90 to-transparent px-4 py-2.5 flex items-center justify-between text-xs text-slate-200">
          <span className="truncate">{statusMessage}</span>
          <span className="font-mono text-[11px] text-slate-400 shrink-0 ml-2">
            {modelStatus === "ready" ? "WASM Offline OK" : modelStatus === "loading" ? "Loading WASM..." : "Sim Only"}
          </span>
        </div>
      </div>

      {/* MAE Goniometer Verification Strip (shown when frozen) */}
      {frozen && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
          <div>
            <b>MAE Goniometer Check (Frozen Frame):</b> Filtered 3D Angle ={" "}
            <span className="font-mono font-bold text-base">{liveBadge.primaryAngleDeg.toFixed(1)}°</span>{" "}
            (Raw 3D = <span className="font-mono">{liveBadge.rawPrimaryAngleDeg.toFixed(1)}°</span>)
          </div>
          <span className="text-amber-800">Compare with smartphone goniometer app to compute MAE.</span>
        </div>
      )}
    </div>
  );
}
