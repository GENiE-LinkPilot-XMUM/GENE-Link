"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  MessageSquare,
  Play,
  Send,
  Square,
} from "lucide-react";
import { AgentReviewCard } from "@/components/AgentReviewCard";
import { LiveTelemetry, RehabCameraCanvas } from "@/components/RehabCameraCanvas";
import { fetchNextPlan, submitSessionForAnalysis } from "@/lib/api";
import { EXERCISE_ORDER, EXERCISES, getPhaseForWeek } from "@/lib/exercises";
import { loadLocalState } from "@/lib/mockEngine";
import {
  AgentAnalysisResponse,
  CameraView,
  ErrorKeyframe,
  ExerciseId,
  NextPlanResponse,
  TargetSide,
} from "@/lib/types";

export default function TrainPage() {
  const [week, setWeek] = useState(4);
  const [exercise, setExercise] = useState<ExerciseId>("mini_squat");
  const [view, setView] = useState<CameraView>("front");
  const [preferredSide, setPreferredSide] = useState<TargetSide>("auto");
  const [plan, setPlan] = useState<NextPlanResponse | null>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [sessionResetToken, setSessionResetToken] = useState(0);
  const [telemetry, setTelemetry] = useState<LiveTelemetry | null>(null);
  const [keyframes, setKeyframes] = useState<ErrorKeyframe[]>([]);

  const [showVasForm, setShowVasForm] = useState(false);
  const [painScore, setPainScore] = useState(2);
  const [followUpAnswer, setFollowUpAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [analysis, setAnalysis] = useState<AgentAnalysisResponse | null>(null);

  const loadPlanForWeek = useCallback(async (w: number) => {
    const p = await fetchNextPlan("mock_user_01", w);
    setPlan(p);
    setExercise(p.exercise);
    setView(EXERCISES[p.exercise].recommendedView);
  }, []);

  useEffect(() => {
    const local = loadLocalState();
    setWeek(local.profile.post_op_week);
    setPreferredSide(local.profile.surgical_side);
    loadPlanForWeek(local.profile.post_op_week);
  }, [loadPlanForWeek]);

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
    setShowVasForm(false);
    setKeyframes([]);
    setSessionResetToken((n) => n + 1);
    setIsRecording(true);
  };

  const handleFinish = () => {
    setIsRecording(false);
    setShowVasForm(true);
  };

  const handleKeyframe = useCallback((kf: ErrorKeyframe) => {
    setKeyframes((prev) => (prev.length >= 2 ? prev : [...prev, kf]));
  }, []);

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      const c = telemetry?.counters;
      const holds = c?.holdsSec ?? [];
      const avgHold = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : 0;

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
      });

      setAnalysis(res);
      setShowVasForm(false);
      setFollowUpAnswer("");
      await loadPlanForWeek(week);
    } finally {
      setSubmitting(false);
    }
  };

  const counters = telemetry?.counters;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Edge CV Canvas + Real-time Telemetry */}
        <div className="lg:col-span-8 space-y-4">
          <RehabCameraCanvas
            exercise={exercise}
            capAngleDeg={activeCap}
            targetReps={targetReps}
            view={view}
            preferredSide={preferredSide}
            isRecording={isRecording}
            sessionResetToken={sessionResetToken}
            onTelemetry={setTelemetry}
            onKeyframeCaptured={handleKeyframe}
          />

          {/* Live Telemetry Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-center shadow-sm">
              <div className="text-2xl font-bold font-mono text-slate-900">
                {telemetry ? `${Math.round(telemetry.primaryAngleDeg)}°` : "--"}
              </div>
              <div className="text-[11px] font-medium text-slate-500 mt-0.5">
                {exSpec.primaryMetricLabel}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-center shadow-sm">
              <div className="text-2xl font-bold font-mono text-teal-700">
                {counters?.reps ?? 0}
                <span className="text-sm text-slate-400 font-normal">/{targetReps}</span>
              </div>
              <div className="text-[11px] font-medium text-slate-500 mt-0.5">Valid Reps</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-center shadow-sm">
              <div className="text-2xl font-bold font-mono text-slate-900">
                {Math.round(counters?.maxPrimaryAngle ?? 0)}°
              </div>
              <div className="text-[11px] font-medium text-slate-500 mt-0.5">Peak Angle</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-center shadow-sm">
              <div
                className={`text-2xl font-bold font-mono ${
                  (exercise === "slr" ? counters?.extensionLagEvents : counters?.valgusEvents)
                    ? "text-rose-600"
                    : "text-slate-900"
                }`}
              >
                {exercise === "slr"
                  ? (counters?.extensionLagEvents ?? 0)
                  : (counters?.valgusEvents ?? 0)}
              </div>
              <div className="text-[11px] font-medium text-slate-500 mt-0.5">
                {exercise === "slr" ? "Extension Lag" : "Knee Valgus"}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-center shadow-sm">
              <div
                className={`text-2xl font-bold font-mono ${
                  (counters?.overLimitEvents ?? 0) > 0 ? "text-rose-600" : "text-slate-900"
                }`}
              >
                {counters?.overLimitEvents ?? 0}
              </div>
              <div className="text-[11px] font-medium text-slate-500 mt-0.5">Over Cap</div>
            </div>
          </div>

          {/* Captured Error Keyframes Strip */}
          {keyframes.length > 0 && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-4">
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-2 text-xs font-bold text-rose-800">
                  <AlertCircle className="h-4 w-4" />
                  Auto-Captured Error Keyframes ({keyframes.length}/2) — Sent to Multimodal Agent
                </div>
                <span className="text-[11px] text-rose-600">Only fault snapshots leave the browser</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {keyframes.map((kf, idx) => (
                  <div key={idx} className="overflow-hidden rounded-xl border border-rose-200 bg-slate-900">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={kf.dataUrl} alt={kf.reason} className="w-full aspect-[4/3] object-cover" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Session Control Panel & VAS Submission */}
        <aside className="lg:col-span-4 space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Session Controls</h2>
              <span className="rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[11px] font-semibold text-teal-800">
                Cap ≤ {activeCap}°
              </span>
            </div>

            {plan?.action === "pause" && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
                <b>Safety Pause Active:</b> Your last session triggered a guardrail pause. Please rest and consult your clinician. Controls below remain unlocked for demo verification only.
              </div>
            )}

            {/* Exercise Selector */}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Exercise Protocol (Whitelist)
              </label>
              <div className="grid grid-cols-1 gap-1.5">
                {EXERCISE_ORDER.map((id) => {
                  const spec = EXERCISES[id];
                  const locked = week < spec.minWeek;
                  const active = exercise === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={isRecording || locked}
                      onClick={() => handleExerciseChange(id)}
                      className={`text-left rounded-xl border px-3 py-2 transition-colors ${
                        active
                          ? "border-teal-500 bg-teal-50/70 text-teal-950"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      } disabled:opacity-45`}
                    >
                      <div className="flex items-center justify-between text-xs font-bold">
                        <span>{spec.name}</span>
                        {locked ? (
                          <span className="text-[10px] text-amber-700">Unlocks Wk {spec.minWeek}</span>
                        ) : active ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-teal-600" />
                        ) : null}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">{spec.safetyNote}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Week, Camera View & Surgical Leg */}
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Post-Op Wk
                </label>
                <input
                  type="number"
                  min={0}
                  max={52}
                  disabled={isRecording}
                  value={week}
                  onChange={(e) => {
                    const nextW = Math.max(0, Math.min(52, Number(e.target.value) || 0));
                    setWeek(nextW);
                    loadPlanForWeek(nextW);
                  }}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Camera View
                </label>
                <select
                  value={view}
                  disabled={isRecording}
                  onChange={(e) => setView(e.target.value as CameraView)}
                  className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-semibold text-slate-900 bg-white"
                >
                  <option value="side">Side (ROM/SLR)</option>
                  <option value="front">Front (Valgus)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Target Leg
                </label>
                <select
                  value={preferredSide}
                  disabled={isRecording}
                  onChange={(e) => setPreferredSide(e.target.value as TargetSide)}
                  className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-semibold text-slate-900 bg-white"
                >
                  <option value="auto">Auto</option>
                  <option value="L">Left</option>
                  <option value="R">Right</option>
                </select>
              </div>
            </div>

            {/* Agent Follow-up Question from Last Session */}
            {plan?.question && (
              <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-teal-900">
                  <MessageSquare className="h-3.5 w-3.5" />
                  Agent Follow-Up
                </div>
                <p className="text-xs text-teal-900">{plan.question}</p>
                <input
                  type="text"
                  maxLength={200}
                  value={followUpAnswer}
                  onChange={(e) => setFollowUpAnswer(e.target.value)}
                  placeholder="Optional brief note for the Agent..."
                  className="w-full rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                />
              </div>
            )}

            {/* Start / Finish Buttons */}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleStart}
                disabled={isRecording}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-40 transition-colors"
              >
                <Play className="h-4 w-4" />
                Start Set
              </button>
              <button
                type="button"
                onClick={handleFinish}
                disabled={!isRecording}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-40 transition-colors"
              >
                <Square className="h-4 w-4" />
                Finish Set
              </button>
            </div>

            {/* VAS Pain Score & Agent Submit Panel */}
            {showVasForm && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-800">
                    Post-Session Pain (VAS 0–10)
                  </label>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                      painScore >= 6
                        ? "bg-rose-100 text-rose-700"
                        : painScore >= 4
                          ? "bg-amber-100 text-amber-800"
                          : "bg-emerald-100 text-emerald-700"
                    }`}
                  >
                    {painScore} / 10
                  </span>
                </div>

                <input
                  type="range"
                  min={0}
                  max={10}
                  value={painScore}
                  onChange={(e) => setPainScore(Number(e.target.value))}
                  className="w-full accent-teal-600"
                />
                <div className="flex justify-between text-[10px] text-slate-500">
                  <span>0 No Pain</span>
                  <span>4–5 Caution</span>
                  <span className="font-semibold text-rose-600">6+ Guardrail Pause</span>
                </div>

                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {submitting ? "Analyzing with Agent & Guardrails..." : "Submit to Planning Agent"}
                </button>
              </div>
            )}
          </div>

          {/* Exercise Guidance Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm text-xs text-slate-600 space-y-1.5">
            <div className="font-bold text-slate-900">How to Perform: {exSpec.name}</div>
            <p className="leading-relaxed">{exSpec.targetDescription}</p>
            <div className="pt-1 text-[11px] text-slate-500">
              Target Muscles: <span className="font-medium text-slate-700">{exSpec.muscles.join(", ")}</span>
            </div>
          </div>
        </aside>
      </div>

      {/* Post-Session Agent Review Card */}
      {analysis && (
        <AgentReviewCard
          analysis={analysis}
          title="Just Completed — Multimodal Agent Review & Next Plan"
        />
      )}
    </div>
  );
}
