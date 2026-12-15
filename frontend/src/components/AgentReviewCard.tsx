"use client";

import { useEffect } from "react";
import { EXERCISES } from "@/lib/exercises";
import { emitCoachCue } from "@/lib/voiceCoach";
import { AgentAnalysisResponse } from "@/lib/types";

interface Props {
  analysis: AgentAnalysisResponse;
  compact?: boolean;
  /** Have the pixel pet read this review aloud. Only for fresh results, not history shown on page load. */
  announce?: boolean;
}

/**
 * Matches web/style.css #result card:
 * white rounded card with 4px left status border (#dc2626 pause, #d97706 downgrade, #16a34a progress)
 * and structured audit log (.log with amber guard entries and green final entry).
 */
export function AgentReviewCard({ analysis, compact = false, announce = false }: Props) {
  const borderColor =
    analysis.next_session_action === "pause"
      ? "border-l-[#dc2626]"
      : analysis.next_session_action === "downgrade"
        ? "border-l-[#d97706]"
        : "border-l-[#16a34a]";

  const nextEx = EXERCISES[analysis.next_exercise];

  useEffect(() => {
    if (announce) emitCoachCue("agent", analysis.coaching_feedback, analysis.safety_alert);
  }, [analysis.coaching_feedback, analysis.safety_alert, announce]);

  return (
    <div className={`kp-card p-3.5 border-l-4 ${borderColor} space-y-2.5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b className="text-[14px] tracking-wide">
          {analysis.next_session_action.toUpperCase()}
          {analysis.safety_alert ? " · SAFETY PAUSE" : ""}
        </b>
        <span className="text-[12px] text-[#86868b]">agent={analysis.agent_mode}</span>
      </div>

      <p className="text-[14px] text-[#1d1d1f] m-0 leading-relaxed">{analysis.coaching_feedback}</p>

      <div className="text-[12px] text-[#555]">
        Next: <b>{nextEx.name}</b> · Cap <b>{analysis.updated_max_flexion}°</b> ·{" "}
        <b>{analysis.updated_target_reps === 0 ? "0 (Rest)" : `${analysis.updated_target_reps} reps`}</b>
      </div>

      {analysis.question && (
        <div className="text-[12px] bg-[#f6f6f4] rounded-[8px] px-2.5 py-2 text-[#1d1d1f]">
          <b>Next Follow-up:</b> {analysis.question}
        </div>
      )}

      {!compact && analysis.error_keyframes && analysis.error_keyframes.length > 0 && (
        <div className="grid grid-cols-2 gap-2 pt-1">
          {analysis.error_keyframes.map((src, i) => (
            <div key={i} className="rounded-[8px] overflow-hidden bg-black">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={src}
                alt={`Captured error keyframe ${i + 1}`}
                className="w-full aspect-[4/3] object-cover block"
              />
            </div>
          ))}
        </div>
      )}

      {analysis.clinician_report && (
        <div className="text-[12px] text-[#555] bg-[#f6f6f4] rounded-[8px] p-2.5 font-mono leading-relaxed">
          <div className="font-sans font-semibold text-[#1d1d1f] mb-0.5">Clinician Summary</div>
          {analysis.clinician_report}
        </div>
      )}

      {analysis.agent_log.length > 0 && (
        // the full trail is for the curious and for clinicians; opened by default when the guardrail stepped in
        <details open={analysis.agent_log.some((e) => e.kind === "guard")} className="text-[12px] text-[#555]">
          <summary className="cursor-pointer select-none">
            How the agent decided ({analysis.agent_log.length} steps)
            {analysis.agent_log.some((e) => e.kind === "guard") ? " · safety guard stepped in" : ""}
          </summary>
        <ul className="pl-[18px] mt-1 mb-0 space-y-0.5 text-[12px] text-[#555] list-disc">
          {analysis.agent_log.map((entry, idx) => {
            const cls =
              entry.kind === "guard"
                ? "text-[#b45309] font-semibold"
                : entry.kind === "final"
                  ? "text-[#166534]"
                  : "text-[#555]";
            return (
              <li key={idx} className={cls}>
                <b>{entry.kind}</b> {entry.text}
              </li>
            );
          })}
        </ul>
        </details>
      )}
    </div>
  );
}
