"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ArrowRight,
  Calendar,
  FileUp,
  RotateCcw,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import { AgentReviewCard } from "@/components/AgentReviewCard";
import { RomTrendChart } from "@/components/RomTrendChart";
import { StreakCard } from "@/components/StreakCard";
import { fetchDashboard } from "@/lib/api";
import { EXERCISES, getPhaseForWeek } from "@/lib/exercises";
import { resetLocalState } from "@/lib/mockEngine";
import { AgentAnalysisResponse, DashboardSnapshot } from "@/lib/types";

export default function DashboardPage() {
  const [data, setData] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await fetchDashboard();
      setData(snap);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const handler = () => load();
    window.addEventListener("kinepilot-mode-change", handler);
    return () => window.removeEventListener("kinepilot-mode-change", handler);
  }, [load]);

  const handleResetDemo = () => {
    resetLocalState();
    load();
  };

  if (loading || !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-24 rounded-2xl bg-slate-200/70" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 h-80 rounded-2xl bg-slate-200/70" />
          <div className="h-80 rounded-2xl bg-slate-200/70" />
        </div>
      </div>
    );
  }

  const phase = getPhaseForWeek(data.profile.post_op_week);
  const nextEx = EXERCISES[data.nextPlan.exercise];
  const latestDecision = data.decisions[0];
  const latestReview: AgentAnalysisResponse | null = latestDecision
    ? {
        safety_alert: latestDecision.final.next_session_action === "pause",
        next_session_action: latestDecision.final.next_session_action,
        updated_max_flexion: latestDecision.final.updated_max_flexion,
        updated_target_reps: latestDecision.final.updated_target_reps,
        next_exercise: latestDecision.final.next_exercise,
        reason: String((latestDecision.rules as { reason?: string }).reason ?? "rule baseline"),
        coaching_feedback:
          latestDecision.final.coaching_feedback ??
          "Session logged. Deterministic safety guardrails verified the next prescription.",
        agent_mode: (latestDecision.mode as "llm" | "rules" | "mock") || "rules",
        agent_log: latestDecision.log ?? [],
        question: latestDecision.final.question ?? "",
        clinician_report: latestDecision.final.clinician_report ?? "",
      }
    : null;

  const latestRom = data.history.length > 0 ? Math.round(data.history[data.history.length - 1].max_flex) : 0;

  return (
    <div className="space-y-6">
      {/* Patient Hero Banner */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-xs font-semibold text-teal-800">
              <Calendar className="h-3.5 w-3.5" />
              Post-Op Week {data.profile.post_op_week}
            </span>
            <span className="text-xs font-medium text-slate-500">{phase.phase_label}</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
            {data.profile.patient_name}
          </h1>
          <p className="text-sm text-slate-600">
            {data.profile.graft_type} · Surgical Side:{" "}
            <b>{data.profile.surgical_side === "L" ? "Left Knee" : "Right Knee"}</b> · Active Safe Cap:{" "}
            <b className="text-teal-700">{data.nextPlan.max_flexion_deg}°</b>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/onboarding"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            <FileUp className="h-4 w-4" />
            Update Record PDF
          </Link>
          <Link
            href="/train"
            className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-teal-700 transition-colors"
          >
            Start Next Session
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </section>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">Next Prescribed Exercise</div>
          <div className="mt-1 text-base font-bold text-slate-900">{nextEx.name}</div>
          <div className="mt-1 text-xs text-teal-700 font-medium">
            {data.nextPlan.action === "pause"
              ? "Paused by Safety Guardrail"
              : `${data.nextPlan.target_reps} reps · ≤ ${data.nextPlan.max_flexion_deg}° cap`}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">Latest Peak ROM</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{latestRom}°</div>
          <div className="mt-1 text-xs text-slate-500">Phase cap: {phase.max_flexion_deg}°</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">Sessions Logged</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{data.history.length}</div>
          <div className="mt-1 text-xs text-slate-500">100% edge-processed video</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">Guardrail Status</div>
          <div className="mt-1 inline-flex items-center gap-1.5 text-base font-bold text-emerald-700">
            <ShieldCheck className="h-5 w-5" />
            Active &amp; Enforced
          </div>
          <div className="mt-1 text-xs text-slate-500">Pain ≥ 6 auto-pauses</div>
        </div>
      </section>

      {/* Main Grid: ROM Trend Chart + Streak Card */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-teal-600" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">ROM Progression Trend</h2>
                <p className="text-xs text-slate-500">
                  3D peak angle achieved per session vs. deterministic post-op safety ceiling
                </p>
              </div>
            </div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600">
              {data.mode === "live" ? "Live DB" : "Simulated Demo Data"}
            </span>
          </div>
          <RomTrendChart history={data.history} />
        </div>

        <StreakCard
          patientId={data.profile.patient_id}
          streakDays={data.streakDays}
          weeklyGoalDays={data.weeklyGoalDays}
          calendar={data.streakCalendar}
        />
      </section>

      {/* Latest Agent Review Card + Recent Session Table */}
      <section className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <div className="lg:col-span-3">
          {latestReview ? (
            <AgentReviewCard
              analysis={latestReview}
              title="Latest Agent Plan & Guardrail Review"
            />
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              No agent review recorded yet. Complete a session in Live Rehab to generate a guarded review.
            </div>
          )}
        </div>

        <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-teal-600" />
                <h3 className="text-sm font-semibold text-slate-900">Recent Sessions</h3>
              </div>
              {data.mode === "mock" && (
                <button
                  type="button"
                  onClick={handleResetDemo}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset Demo
                </button>
              )}
            </div>

            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {[...data.history].reverse().slice(0, 8).map((row, idx) => (
                <div
                  key={`${row.ts}-${idx}`}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-800">
                      {row.exercise ? EXERCISES[row.exercise].shortName : "Rehab"} · Week {row.week}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {new Date(row.ts * 1000).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                      })}{" "}
                      · {row.reps}/{row.target} reps · {Math.round(row.max_flex)}° · VAS {row.pain}/10
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                      row.action === "pause"
                        ? "bg-rose-100 text-rose-700"
                        : row.action === "downgrade"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-emerald-100 text-emerald-700"
                    }`}
                  >
                    {row.action}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600">
            <div className="font-semibold text-slate-800 mb-1">Active Contraindications</div>
            <ul className="list-disc pl-4 space-y-0.5">
              {data.profile.contraindications.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
