"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  MessageSquare,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { EXERCISES } from "@/lib/exercises";
import { AgentAnalysisResponse } from "@/lib/types";

interface Props {
  analysis: AgentAnalysisResponse;
  title?: string;
}

export function AgentReviewCard({ analysis, title = "Agent Session Review & Guardrail Audit" }: Props) {
  const [showLogs, setShowLogs] = useState(true);

  const actionStyles = {
    progress: {
      badge: "bg-emerald-100 text-emerald-800 border-emerald-200",
      border: "border-l-emerald-500",
      label: "PROGRESS",
      icon: ArrowUpRight,
    },
    downgrade: {
      badge: "bg-amber-100 text-amber-800 border-amber-200",
      border: "border-l-amber-500",
      label: "DOWNGRADE LOAD",
      icon: ArrowDownRight,
    },
    pause: {
      badge: "bg-rose-100 text-rose-800 border-rose-200",
      border: "border-l-rose-600",
      label: "SAFETY PAUSE",
      icon: ShieldAlert,
    },
  }[analysis.next_session_action];

  const ActionIcon = actionStyles.icon;
  const nextExSpec = EXERCISES[analysis.next_exercise];

  return (
    <div
      className={`rounded-2xl border border-slate-200 border-l-4 ${actionStyles.border} bg-white p-5 shadow-sm space-y-4`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-teal-600" />
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
            mode: {analysis.agent_mode}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${actionStyles.badge}`}
          >
            <ActionIcon className="h-3.5 w-3.5" />
            {actionStyles.label}
          </span>
        </div>
      </div>

      {/* Safety Alert Banner */}
      {analysis.safety_alert && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
          <div>
            <div className="font-bold">Deterministic Safety Guardrail Triggered</div>
            <p className="mt-0.5 text-rose-800">
              Progression was automatically blocked ({analysis.reason}). Code guardrails always override LLM proposals when pain ≥ 6 or safety caps are repeatedly breached.
            </p>
          </div>
        </div>
      )}

      {/* Coaching Feedback */}
      <div className="rounded-xl bg-slate-50 border border-slate-100 p-3.5">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
          Coaching Feedback
        </div>
        <p className="text-sm text-slate-800 leading-relaxed">{analysis.coaching_feedback}</p>
      </div>

      {/* Mutated Next Session Plan */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="text-[11px] text-slate-500">Next Exercise</div>
          <div className="text-sm font-bold text-slate-900 mt-0.5">{nextExSpec.name}</div>
        </div>
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="text-[11px] text-slate-500">Guarded Angle Cap</div>
          <div className="text-sm font-bold text-teal-700 mt-0.5">{analysis.updated_max_flexion}° max</div>
        </div>
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="text-[11px] text-slate-500">Next Target Reps</div>
          <div className="text-sm font-bold text-slate-900 mt-0.5">
            {analysis.updated_target_reps === 0 ? "0 (Rest)" : `${analysis.updated_target_reps} reps`}
          </div>
        </div>
      </div>

      {/* Follow-up Question */}
      {analysis.question && (
        <div className="flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50/60 p-3 text-xs text-teal-950">
          <MessageSquare className="h-4 w-4 shrink-0 text-teal-600 mt-0.5" />
          <div>
            <span className="font-semibold">Agent Follow-up for Next Session: </span>
            {analysis.question}
          </div>
        </div>
      )}

      {/* Captured Error Keyframes */}
      {analysis.error_keyframes && analysis.error_keyframes.length > 0 && (
        <div>
          <div className="text-xs font-semibold text-slate-700 mb-2">
            Multimodal Error Keyframes Analyzed ({analysis.error_keyframes.length})
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {analysis.error_keyframes.map((src, i) => (
              <div key={i} className="overflow-hidden rounded-xl border border-rose-200 bg-slate-900">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt={`Captured biomechanical error keyframe ${i + 1}`}
                  className="w-full aspect-[4/3] object-cover"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Clinician Summary */}
      {analysis.clinician_report && (
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1">
            <ClipboardList className="h-3.5 w-3.5 text-slate-500" />
            Clinician Summary
          </div>
          <p className="text-xs text-slate-600 leading-relaxed font-mono">{analysis.clinician_report}</p>
        </div>
      )}

      {/* Agent & Guardrail Audit Log */}
      <div className="border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => setShowLogs((v) => !v)}
          className="flex items-center justify-between w-full text-xs font-semibold text-slate-600 hover:text-slate-900"
        >
          <span>Agent Tool &amp; Deterministic Guardrail Trace ({analysis.agent_log.length} steps)</span>
          {showLogs ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>

        {showLogs && (
          <ul className="mt-2 space-y-1 text-xs font-mono">
            {analysis.agent_log.map((entry, idx) => {
              const color =
                entry.kind === "guard"
                  ? "text-amber-700 bg-amber-50 border-amber-200"
                  : entry.kind === "final"
                    ? "text-emerald-800 bg-emerald-50 border-emerald-200"
                    : "text-slate-600 bg-slate-50 border-slate-100";
              return (
                <li key={idx} className={`rounded-lg border px-2.5 py-1 ${color}`}>
                  <span className="font-bold uppercase mr-2">[{entry.kind}]</span>
                  <span>{entry.text}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
