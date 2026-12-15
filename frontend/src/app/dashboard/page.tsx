"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AgentReviewCard } from "@/components/AgentReviewCard";
import { RomTrendChart } from "@/components/RomTrendChart";
import { ScheduleCard } from "@/components/ScheduleCard";
import { FocusPrepCard } from "@/components/FocusPrepCard";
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
      setData(await fetchDashboard());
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

  if (loading || !data) {
    return <p className="text-[13px] text-[#86868b]">Loading dashboard...</p>;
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
        reason: String((latestDecision.rules as { reason?: string }).reason ?? "rules"),
        coaching_feedback:
          latestDecision.final.coaching_feedback ??
          "Session recorded behind deterministic safety guardrails.",
        agent_mode: (latestDecision.mode as "llm" | "rules" | "mock") || "rules",
        agent_log: latestDecision.log ?? [],
        question: latestDecision.final.question ?? "",
        clinician_report: latestDecision.final.clinician_report ?? "",
      }
    : null;

  const latestRom =
    data.history.length > 0 ? Math.round(data.history[data.history.length - 1].max_flex) : 0;

  return (
    <div className="space-y-5">
      {/* Patient summary header matching template simplicity */}
      <div className="kp-card p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[12px] text-[#86868b]">
            Post-Op Week {data.profile.post_op_week} · {phase.phase_label}
          </div>
          <h1 className="text-[18px] font-bold m-0 mt-0.5">{data.profile.patient_name}</h1>
          <div className="text-[13px] text-[#555] mt-0.5">
            {data.profile.graft_type} · Surgical Side:{" "}
            <b>{data.profile.surgical_side === "L" ? "Left" : "Right"}</b> · Active Cap:{" "}
            <b>{data.nextPlan.max_flexion_deg}°</b>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/onboarding" className="kp-btn-ghost no-underline">
            Update PDF
          </Link>
          <Link href="/train" className="kp-btn no-underline">
            Start Rehab Session
          </Link>
        </div>
      </div>

      {/* 4-column metric strip echoing .stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <div className="kp-card p-3 text-center">
          <b className="block text-[20px]">{nextEx.shortName}</b>
          <small className="text-[#86868b]">
            Next ({data.nextPlan.target_reps} reps · ≤{data.nextPlan.max_flexion_deg}°)
          </small>
        </div>
        <div className="kp-card p-3 text-center">
          <b className="block text-[24px]">{latestRom}°</b>
          <small className="text-[#86868b]">Latest Peak ROM</small>
        </div>
        <div className="kp-card p-3 text-center">
          <b className="block text-[24px]">{data.totalSessions ?? data.history.length}</b>
          <small className="text-[#86868b]">Total Sessions</small>
        </div>
        <div className="kp-card p-3 text-center">
          {data.nextPlan.action === "pause" ? (
            <b className="block text-[20px] text-[#dc2626]">Paused</b>
          ) : (
            <b className="block text-[20px] text-[#16a34a]">Active</b>
          )}
          <small className="text-[#86868b]">Safety guard: pauses if pain ≥ 6/10</small>
        </div>
      </div>

      {/* Two-column main grid matching web/style.css ratio */}
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
        <div className="space-y-5">
          <div className="kp-card p-4">
            <div className="flex items-baseline justify-between mb-3">
              <h2 className="text-[15px] font-semibold m-0">ROM Angle Trend</h2>
              <span className="text-[12px] text-[#86868b]">
                {data.mode === "live" ? "Live DB" : "Simulated Demo"}
              </span>
            </div>
            <RomTrendChart history={data.history} />
          </div>

          {latestReview && (
            <div className="space-y-1.5">
              <h2 className="text-[14px] font-semibold m-0">Latest Agent Review</h2>
              <AgentReviewCard analysis={latestReview} />
            </div>
          )}
        </div>

        <div className="space-y-4">
          <ScheduleCard patientId={data.profile.patient_id} week={data.profile.post_op_week} />
          <FocusPrepCard patientId={data.profile.patient_id} week={data.profile.post_op_week} />
          <StreakCard
            patientId={data.profile.patient_id}
            streakDays={data.streakDays}
            weeklyGoalDays={data.weeklyGoalDays}
            calendar={data.streakCalendar}
          />

          <div className="kp-card p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold m-0">Recent Sessions</h3>
              {data.mode === "mock" && (
                <button
                  type="button"
                  onClick={() => {
                    resetLocalState();
                    load();
                  }}
                  className="text-[12px] text-[#86868b] hover:text-[#1d1d1f] underline bg-transparent border-0 cursor-pointer"
                >
                  Reset Demo
                </button>
              )}
            </div>
            <ul className="pl-[18px] m-0 text-[13px] text-[#555] space-y-1 list-disc">
              {[...data.history].reverse().slice(0, 8).map((r, idx) => (
                <li key={`${r.ts}-${idx}`}>
                  {new Date(r.ts * 1000).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })}{" "}
                  Wk{r.week} {r.reps}/{r.target} · {Math.round(r.max_flex)}° · pain {r.pain} →{" "}
                  <b>{r.action}</b>
                </li>
              ))}
            </ul>
          </div>

          <div className="kp-card p-4 text-[13px] text-[#555]">
            <h3 className="text-[14px] font-semibold text-[#1d1d1f] mt-0 mb-1.5">
              Safety Contraindications
            </h3>
            <ul className="pl-[18px] m-0 space-y-1 list-disc">
              {data.profile.contraindications.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
