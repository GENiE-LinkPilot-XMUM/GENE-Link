"use client";

import { useCallback, useEffect, useState } from "react";
import { AgentReviewCard } from "@/components/AgentReviewCard";
import { ReferenceMatchCard } from "@/components/ReferenceMatchCard";
import {
  LiveTelemetry,
  RehabCameraCanvas,
  VideoSourceMode,
} from "@/components/RehabCameraCanvas";
import {
  fetchDashboard,
  fetchNextPlan,
  fetchReference,
  getApiModePreference,
  saveReference,
  submitSessionForAnalysis,
  syncProfile,
} from "@/lib/api";
import { EXERCISE_ORDER, EXERCISES, getPhaseForWeek } from "@/lib/exercises";
import { loadLocalState } from "@/lib/mockEngine";
import { matchRep, resample, sessionTemplateStats } from "@/lib/templateMatch";
import {
  AgentAnalysisResponse,
  CameraView,
  ErrorKeyframe,
  ExerciseId,
  NextPlanResponse,
  ReferenceTemplate,
  RepCapture,
  RepTracePoint,
  SessionHistoryItem,
  TargetSide,
  TemplateMatch,
} from "@/lib/types";

export default function TrainPage() {
  const [week, setWeek] = useState(4);
  const [exercise, setExercise] = useState<ExerciseId>("mini_squat");
  const [view, setView] = useState<CameraView>("front");
  const [preferredSide, setPreferredSide] = useState<TargetSide>("auto");
  const [plan, setPlan] = useState<NextPlanResponse | null>(null);
  const [history, setHistory] = useState<SessionHistoryItem[]>([]);

  const [sourceMode, setSourceMode] = useState<VideoSourceMode>("camera");
  const [sourceReady, setSourceReady] = useState(false);
  const [injectFault, setInjectFault] = useState(false);
  const [statusText, setStatusText] = useState("Loading model...");

  const [isRecording, setIsRecording] = useState(false);
  const [sessionResetToken, setSessionResetToken] = useState(0);
  const [telemetry, setTelemetry] = useState<LiveTelemetry | null>(null);
  const [keyframes, setKeyframes] = useState<ErrorKeyframe[]>([]);

  const [showVasForm, setShowVasForm] = useState(false);
  const [painScore, setPainScore] = useState(0);
  const [pauseAck, setPauseAck] = useState(false); // after a guardrail pause, training needs explicit consent
  const [followUpAnswer, setFollowUpAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [offlineFallback, setOfflineFallback] = useState(false);
  const [analysis, setAnalysis] = useState<AgentAnalysisResponse | null>(null);

  // Reference standard: one recorded rep that later reps are compared against.
  const [template, setTemplate] = useState<ReferenceTemplate | null>(null);
  const [matches, setMatches] = useState<TemplateMatch[]>([]);
  const [lastTrace, setLastTrace] = useState<RepTracePoint[] | null>(null);
  const [refMode, setRefMode] = useState(false);

  const loadPlanAndHistory = useCallback(async (w: number) => {
    const [p, snap] = await Promise.all([fetchNextPlan("mock_user_01", w), fetchDashboard()]);
    setPlan(p);
    setExercise(p.exercise);
    setView(EXERCISES[p.exercise].recommendedView);
    setHistory([...snap.history].reverse().slice(0, 8));
  }, []);

  useEffect(() => {
    syncProfile().then((profile) => {
      setWeek(profile.post_op_week);
      setPreferredSide(profile.surgical_side);
      loadPlanAndHistory(profile.post_op_week);
    });

    const onModeChange = () => loadPlanAndHistory(loadLocalState().profile.post_op_week);
    window.addEventListener("kinepilot-mode-change", onModeChange);
    return () => window.removeEventListener("kinepilot-mode-change", onModeChange);
  }, [loadPlanAndHistory]);

  const handleWeekChange = async (nextW: number) => {
    const clamped = Math.max(0, Math.min(52, nextW));
    setWeek(clamped);
    const p = await fetchNextPlan("mock_user_01", clamped);
    setPlan(p);
    setExercise(p.exercise);
    setView(EXERCISES[p.exercise].recommendedView);
  };

  // Load the reference template for the selected exercise (null when none recorded yet).
  useEffect(() => {
    let alive = true;
    fetchReference(exercise).then((t) => {
      if (alive) setTemplate(t);
    });
    setMatches([]);
    setLastTrace(null);
    return () => {
      alive = false;
    };
  }, [exercise]);

  const handleRecordReference = () => {
    if (!sourceReady || isRecording || sourceMode === "synthetic") return;
    setRefMode(true);
    setAnalysis(null);
    setOfflineFallback(false);
    setShowVasForm(false);
    setKeyframes([]);
    setMatches([]);
    setLastTrace(null);
    setSessionResetToken((n) => n + 1);
    setIsRecording(true);
    setStatusText("Recording reference - perform one clean rep, then the standard is locked in.");
  };

  const handleCancelReference = () => {
    setRefMode(false);
    setIsRecording(false);
    setStatusText("Reference recording cancelled.");
  };

  const handleSourceReadyChange = useCallback((ready: boolean) => {
    setSourceReady(ready);
    if (!ready) {
      setRefMode((prev) => {
        if (prev) setIsRecording(false);
        return false;
      });
    }
  }, []);

  const handleRepCaptured = useCallback(
    async (rep: RepCapture) => {
      if (refMode) {
        const payload = {
          exercise,
          view,
          label: `Reference rep (${EXERCISES[exercise].shortName})`,
          // Store a fixed-size curve: a long rep can produce >200 raw samples, which the API rejects.
          points: resample(rep.trace, 60).map((angle, i) => [Number((i / 59).toFixed(4)), Number(angle.toFixed(2))] as [number, number]),
          peak: Number(rep.peak.toFixed(2)),
          duration_sec: Number(rep.durationSec.toFixed(2)),
        };
        setIsRecording(false);
        setRefMode(false);
        const res = await saveReference(payload);
        if (res.ok) {
          const saved = await fetchReference(exercise);
          setTemplate(saved ?? { ...payload, source: "reference", created_at: Date.now() / 1000 });
          setStatusText(
            `Reference locked in (${rep.durationSec.toFixed(1)} s, peak ${Math.round(rep.peak)} deg). Start a session to compare.`
          );
        } else {
          setStatusText(`Could not save reference: ${res.error ?? "unknown error"}`);
        }
        return;
      }
      // The rep that is already in progress when recording starts is truncated; scoring it would
      // report a meaningless match (e.g. 21%). Ignore anything far shorter than the reference.
      const minSec = template ? Math.max(0.35, template.duration_sec * 0.5) : 0;
      if (template && rep.durationSec < minSec) {
        setStatusText(`Ignored a partial rep (${rep.durationSec.toFixed(1)} s) - start the next one from standing.`);
        return;
      }
      setLastTrace(rep.trace);
      if (template) {
        setMatches((prev) => [...prev, matchRep(rep, template)]);
      }
    },
    [refMode, exercise, view, template]
  );

  const handleExerciseChange = (nextEx: ExerciseId) => {
    setExercise(nextEx);
    setView(EXERCISES[nextEx].recommendedView);
  };

  const phase = getPhaseForWeek(week);
  const activeCap =
    exercise === "slr"
      ? Math.min(plan?.max_flexion_deg ?? phase.max_slr_deg, phase.max_slr_deg)
      : Math.min(plan?.max_flexion_deg ?? phase.max_flexion_deg, phase.max_flexion_deg);
  const targetReps = Math.max(4, plan?.target_reps ?? phase.default_reps);
  const exSpec = EXERCISES[exercise];

  const handleStart = () => {
    setAnalysis(null);
    setOfflineFallback(false);
    setShowVasForm(false);
    setKeyframes([]);
    setMatches([]);
    setLastTrace(null);
    setSessionResetToken((n) => n + 1);
    setPainScore(0); // the patient rates pain fresh each session
    setIsRecording(true);
    setStatusText(`Tracking active — perform ${exSpec.name}.`);
  };

  const handleFinish = () => {
    if (refMode) return;
    setIsRecording(false);
    setShowVasForm(true);
    const count = telemetry?.counters.reps ?? 0;
    setStatusText(`Completed ${count} reps. How much does your knee hurt right now (0 = none, 10 = worst)? Then submit.`);
  };

  const handleKeyframe = useCallback((kf: ErrorKeyframe) => {
    setKeyframes((prev) => (prev.length >= 2 ? prev : [...prev, kf]));
  }, []);

  const handleSubmit = async () => {
    setSubmitting(true);
    setStatusText("Agent analyzing session...");
    try {
      const c = telemetry?.counters;
      const holds = c?.holdsSec ?? [];
      const avgHold = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : 0;

      const flow = sessionTemplateStats(matches);
      const res = await submitSessionForAnalysis({
        patient_id: "mock_user_01",
        exercise,
        week,
        target_reps: targetReps,
        completed_reps: c?.reps ?? 0,
        max_flexion_deg: Math.round(c?.maxPrimaryAngle ?? 0),
        cap_flexion_deg: activeCap,
        over_limit_events: c?.overLimitEvents ?? 0,
        knee_valgus_events: c?.valgusEvents ?? 0,
        extension_lag_events: c?.extensionLagEvents ?? 0,
        avg_hold_sec: Number(avgHold.toFixed(1)),
        pain_score: painScore,
        error_keyframes: keyframes.map((k) => k.dataUrl),
        last_answer: plan?.question ? followUpAnswer.trim().slice(0, 200) : "",
        template_score: flow?.score,
        template_worst_phase_pct: flow?.worstPhasePct,
        template_delta_deg: flow?.worstDeltaDeg,
        template_reps: flow?.reps ?? 0,
      });

      const fellBackOffline = res.agent_mode === "mock" && getApiModePreference() !== "mock";
      setOfflineFallback(fellBackOffline);
      setAnalysis(res);
      setShowVasForm(false);
      setFollowUpAnswer("");
      setPauseAck(false); // consent is per session
      await loadPlanAndHistory(week);
      setStatusText(
        fellBackOffline
          ? "Backend unreachable — evaluated locally in offline mode (not saved to server DB)."
          : "Submitted."
      );
    } catch (err) {
      setStatusText(`Submission failed: ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setSubmitting(false);
    }
  };

  const counters = telemetry?.counters;

  return (
    /* Exact two-column grid from web/style.css: minmax(0, 1fr) 320px */
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_320px] md:grid-rows-[auto_1fr] gap-x-6 gap-y-3 items-start">
      {/* Patient-facing summary: what to do now, in plain words. First in the DOM so phones show it above the
          camera; on desktop it sits at the top of the right column. Week comes from the discharge record. */}
      <div className="kp-card p-3 space-y-0.5 md:col-start-2 md:row-start-1" aria-live="polite">
        <div className="text-[12px] text-[#86868b]">
          Today · post-op week {week} · {phase.phase_label.split("·")[1]?.trim() ?? ""}
        </div>
        <div className="text-[17px] font-semibold">{exSpec.name}</div>
        <div className="text-[14px]">
          {plan?.action === "pause" && <b className="text-[#b91c1c]">Rest advised · if cleared: </b>}
          {plan?.mini && <b className="text-[#16a34a]">Mini session · 1 set of </b>}
          {targetReps} reps · {exercise === "slr" ? "lift your leg" : "bend your knee"} up to{" "}
          <b className="text-[#c2410c]">{activeCap}°</b>, no further
        </div>
      </div>

      {/* Left .cam section */}
      <section className="space-y-3 md:col-start-1 md:row-start-1 md:row-span-2">
        <RehabCameraCanvas
          exercise={exercise}
          capAngleDeg={activeCap}
          targetReps={targetReps}
          view={view}
          preferredSide={preferredSide}
          isRecording={isRecording}
          injectFault={injectFault}
          sessionResetToken={sessionResetToken}
          onTelemetry={setTelemetry}
          onKeyframeCaptured={handleKeyframe}
          onRepCaptured={handleRepCaptured}
          onStatusChange={setStatusText}
          onSourceModeChange={setSourceMode}
          onSourceReady={handleSourceReadyChange}
        />

        {/* Exact 5-column .stats strip from web/index.html & web/style.css */}
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 [&_small]:block [&_small]:leading-tight">
          <div className="kp-card p-2 text-center">
            <b className="block text-[24px] leading-tight">
              {telemetry ? Math.round(telemetry.primaryAngleDeg) : "--"}
            </b>
            <small className="text-[#86868b] text-[12px]">{exSpec.primaryMetricLabel} °</small>
          </div>
          <div className="kp-card p-2 text-center">
            <b className="block text-[24px] leading-tight">{counters?.reps ?? 0}</b>
            <small className="text-[#86868b] text-[12px]">Reps / {targetReps}</small>
          </div>
          <div className="kp-card p-2 text-center">
            <b className="block text-[24px] leading-tight">
              {Math.round(counters?.maxPrimaryAngle ?? 0)}
            </b>
            <small className="text-[#86868b] text-[12px]">Peak °</small>
          </div>
          <div className="kp-card p-2 text-center">
            <b
              className={`block text-[24px] leading-tight ${
                (exercise === "slr" ? counters?.extensionLagEvents : counters?.valgusEvents)
                  ? "text-[#dc2626]"
                  : ""
              }`}
            >
              {exercise === "slr"
                ? (counters?.extensionLagEvents ?? 0)
                : (counters?.valgusEvents ?? 0)}
            </b>
            <small className="text-[#86868b] text-[12px]">
              {exercise === "slr" ? "Ext Lag" : "Valgus"}
            </small>
          </div>
          <div className="kp-card p-2 text-center">
            <b
              className={`block text-[24px] leading-tight ${
                (counters?.overLimitEvents ?? 0) > 0 ? "text-[#dc2626]" : ""
              }`}
            >
              {counters?.overLimitEvents ?? 0}
            </b>
            <small className="text-[#86868b] text-[12px]">Over Cap</small>
          </div>
        </div>

        <ReferenceMatchCard
          template={template}
          matches={matches}
          lastTrace={lastTrace}
          refMode={refMode}
          referenceDisabled={sourceMode === "synthetic" || !sourceReady || isRecording}
          referenceDisabledReason={
            sourceMode === "synthetic"
              ? "Unavailable in Simulated Pose — record from the camera or a preset video."
              : !sourceReady
                ? "Enable the camera or load a video first to record a reference rep."
                : "Finish the current session before re-recording the reference."
          }
          onRecordReference={handleRecordReference}
          onCancelReference={handleCancelReference}
        />

        {/* Auto-captured error keyframes (shown when faults occur) */}
        {keyframes.length > 0 && (
          <div className="kp-card p-3 space-y-2 border-l-4 border-l-[#dc2626]">
            <div className="flex items-center justify-between text-[13px]">
              <b>Captured Error Keyframes ({keyframes.length}/2)</b>
              <span className="text-[12px] text-[#86868b]">Attached for multimodal agent review</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {keyframes.map((kf, idx) => (
                <div key={idx} className="rounded-[8px] overflow-hidden bg-black">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={kf.dataUrl} alt={kf.reason} className="w-full aspect-[4/3] object-cover block" />
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Right aside (320px) matching web/index.html control order */}
      <aside className="space-y-3 md:col-start-2 md:row-start-2">
        <label className="block">
          <span className="text-[14px]">Exercise</span>
          <select
            value={exercise}
            disabled={isRecording}
            onChange={(e) => handleExerciseChange(e.target.value as ExerciseId)}
            className="kp-input"
          >
            {EXERCISE_ORDER.map((id) => {
              const spec = EXERCISES[id];
              const locked = week < spec.minWeek;
              return (
                <option key={id} value={id} disabled={locked}>
                  {spec.name}
                  {locked ? ` (Week ${spec.minWeek}+)` : ""}
                </option>
              );
            })}
          </select>
        </label>

        <label className="block">
          <span className="text-[14px]">Camera View</span>
          <select
            value={view}
            disabled={isRecording}
            onChange={(e) => setView(e.target.value as CameraView)}
            className="kp-input"
          >
            <option value="side">Side (ROM / SLR)</option>
            <option value="front">Front (Valgus + Flexion)</option>
          </select>
        </label>

        {/* Collapsible <details> panel matching web/index.html */}
        <details className="text-[13px] text-[#555]">
          <summary className="cursor-pointer select-none font-medium text-[#1d1d1f]">
            Sensor &amp; Demo Options
          </summary>
          <div className="mt-2 space-y-2.5 pl-1">
            <label className="block">
              <span>Demo: post-op week</span>
              <input
                type="number"
                min={0}
                max={52}
                disabled={isRecording}
                value={week}
                onChange={(e) => handleWeekChange(Number(e.target.value) || 0)}
                className="kp-input !text-[13px]"
              />
              <span className="text-[11px] text-[#86868b]">
                The server never plans above the week in your discharge record.
              </span>
            </label>
            <label className="block">
              <span>Surgical Leg</span>
              <select
                value={preferredSide}
                disabled={isRecording}
                onChange={(e) => setPreferredSide(e.target.value as TargetSide)}
                className="kp-input !text-[13px]"
              >
                <option value="auto">Auto-detect clearer leg</option>
                <option value="L">Left Leg</option>
                <option value="R">Right Leg</option>
              </select>
            </label>

            <label className="flex items-center gap-2 cursor-pointer text-[#1d1d1f]">
              <input
                type="checkbox"
                checked={injectFault}
                disabled={sourceMode !== "synthetic"}
                onChange={(e) => setInjectFault(e.target.checked)}
              />
              <span>
                Inject fault in Simulated Pose{" "}
                <span className="text-[#86868b]">
                  ({exercise === "slr" ? "Extension Lag" : exercise === "mini_squat" ? "Valgus" : "Over Cap"})
                </span>
              </span>
            </label>
            <p className="text-[12px] text-[#86868b] m-0">{exSpec.safetyNote}</p>
          </div>
        </details>

        {/* .plan text */}
        <p className="text-[#555] text-[14px] m-0">
          {plan?.source === "agent" ? "Plan set by your coaching agent after your last session." : "Starting plan for your recovery phase."}
          {plan?.action === "pause"
            ? " ⚠ Your last session triggered a safety pause: rest and talk to your clinician before training again."
            : ""}
        </p>
        {plan?.action === "pause" && (
          <label className="flex items-center gap-2 text-[13px] text-[#dc2626]">
            <input type="checkbox" checked={pauseAck} onChange={(e) => setPauseAck(e.target.checked)} />
            I am pain-free now or my clinician cleared a gentle check-in session.
          </label>
        )}

        {/* #ask follow-up prompt */}
        {plan?.question && (
          <div className="text-[14px] space-y-1">
            <div>
              <b>Agent Follow-up: </b>
              <span>{plan.question}</span>
            </div>
            <input
              type="text"
              maxLength={200}
              value={followUpAnswer}
              onChange={(e) => setFollowUpAnswer(e.target.value)}
              placeholder="Brief answer (optional)"
              className="kp-input !text-[13px]"
            />
          </div>
        )}

        {/* .row primary buttons matching web/index.html */}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleStart}
            // needs a live source (PR #2) and, after a guardrail pause, explicit consent
            disabled={isRecording || !sourceReady || (plan?.action === "pause" && !pauseAck)}
            title={sourceReady ? undefined : "Enable the camera, load a video, or switch to Simulated Pose"}
            className="kp-btn flex-1"
          >
            Start Session
          </button>
          <button
            type="button"
            onClick={handleFinish}
            disabled={!isRecording || refMode}
            className="kp-btn flex-1"
          >
            Finish &amp; Submit
          </button>
        </div>

        {/* .status line */}
        <p className="text-[#86868b] text-[13px] m-0">{statusText}</p>

        {/* #vas pain slider */}
        {showVasForm && (
          <div className="kp-card p-3 space-y-2.5 border border-[#ddd]">
            <label className="block text-[14px]">
              Pain right now (0–10):{" "}
              <b className={painScore >= 6 ? "text-[#dc2626]" : ""}>{painScore}</b>
              <div className="flex items-center gap-2 mt-1">
                <input
                  type="range"
                  min={0}
                  max={10}
                  value={painScore}
                  onChange={(e) => setPainScore(Number(e.target.value))}
                  className="w-[75%] accent-[#1d1d1f]"
                />
                <span className="text-[11px] text-[#86868b]">{painScore >= 6 ? "Pause ≥6" : "0–10"}</span>
              </div>
            </label>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting}
              className="kp-btn w-full"
            >
              {submitting ? "Submitting..." : "Submit to Agent"}
            </button>
          </div>
        )}

        {/* #result card */}
        {offlineFallback && (
          <p role="status" className="text-[12px] text-[#b45309] bg-[#fffbeb] border border-[#fde68a] rounded-[8px] px-2.5 py-2 m-0">
            Backend was unreachable — evaluated with the local offline safety guardrail (not saved to the server database).
          </p>
        )}
        {analysis && <AgentReviewCard analysis={analysis} compact announce />}

        {/* Recent History matching web/index.html h3 + ul#history */}
        <div className="pt-2">
          <h3 className="text-[14px] font-semibold mt-2 mb-1.5">Recent Sessions</h3>
          <ul className="pl-[18px] m-0 text-[13px] text-[#555] space-y-1 list-disc">
            {history.length === 0 ? (
              <li>None yet</li>
            ) : (
              history.map((r, idx) => (
                <li key={`${r.ts}-${idx}`}>
                  {new Date(r.ts * 1000).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })}{" "}
                  Wk{r.week} {r.reps}/{r.target} · {Math.round(r.max_flex)}° · pain {r.pain} →{" "}
                  <b>{r.action}</b>
                </li>
              ))
            )}
          </ul>
        </div>
      </aside>
    </div>
  );
}
