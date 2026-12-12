"use client";

import { useState } from "react";
import { BellRing, Check, Flame, Mail, Send } from "lucide-react";
import { triggerDemoNudge } from "@/lib/api";
import { NudgeDemoResponse, StreakDay } from "@/lib/types";

interface Props {
  patientId: string;
  streakDays: number;
  weeklyGoalDays: number;
  calendar: StreakDay[];
}

export function StreakCard({ patientId, streakDays, weeklyGoalDays, calendar }: Props) {
  const [channel, setChannel] = useState<"telegram" | "email">("telegram");
  const [sending, setSending] = useState(false);
  const [nudgeResult, setNudgeResult] = useState<NudgeDemoResponse | null>(null);

  const completedThisWeek = calendar.filter((d) => d.completed).length;
  const pct = Math.min(100, Math.round((completedThisWeek / Math.max(1, weeklyGoalDays)) * 100));

  const handleSendNudge = async () => {
    setSending(true);
    try {
      const res = await triggerDemoNudge(patientId, channel);
      setNudgeResult(res);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex flex-col justify-between gap-4">
      <div>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-orange-100 text-orange-600">
              <Flame className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Adherence Streak</h2>
              <p className="text-xs text-slate-500">Duolingo-style consistency tracker</p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-bold text-orange-600 leading-none">{streakDays}d</div>
            <div className="text-[11px] text-slate-500 mt-0.5">active streak</div>
          </div>
        </div>

        {/* Weekly progress bar */}
        <div className="mt-4">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-medium text-slate-600">Weekly Adherence Goal</span>
            <span className="font-semibold text-slate-900">
              {completedThisWeek} / {weeklyGoalDays} sessions ({pct}%)
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-orange-400 to-teal-500 transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {/* 7-day dots */}
        <div className="mt-4 grid grid-cols-7 gap-1.5">
          {calendar.map((day) => (
            <div key={day.dateIso} className="flex flex-col items-center gap-1">
              <div
                className={`h-8 w-8 rounded-full flex items-center justify-center text-xs font-semibold border ${
                  day.completed
                    ? "bg-teal-600 border-teal-600 text-white"
                    : day.isToday
                      ? "bg-orange-50 border-orange-300 text-orange-700 border-dashed"
                      : "bg-slate-50 border-slate-200 text-slate-400"
                }`}
              >
                {day.completed ? <Check className="h-4 w-4" /> : day.isToday ? "•" : ""}
              </div>
              <span className={`text-[11px] ${day.isToday ? "font-semibold text-slate-900" : "text-slate-500"}`}>
                {day.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Proactive Nudge Demo Trigger */}
      <div className="pt-3 border-t border-slate-100">
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <BellRing className="h-3.5 w-3.5 text-teal-600" />
            Proactive Inactivity Nudge (Demo)
          </span>
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setChannel("telegram")}
              className={`px-2 py-0.5 rounded-md font-medium ${
                channel === "telegram" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
              }`}
            >
              Telegram
            </button>
            <button
              type="button"
              onClick={() => setChannel("email")}
              className={`px-2 py-0.5 rounded-md font-medium ${
                channel === "email" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
              }`}
            >
              SMTP Email
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSendNudge}
          disabled={sending}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 transition-colors"
        >
          {channel === "telegram" ? <Send className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}
          {sending ? "Sending reminder..." : `Trigger ${channel === "telegram" ? "Telegram" : "Email"} Nudge`}
        </button>

        {nudgeResult && (
          <div className="mt-2.5 rounded-xl border border-teal-200 bg-teal-50/70 p-2.5 text-xs text-slate-700">
            <div className="flex items-center justify-between font-semibold text-teal-900 mb-1">
              <span>Sent via {nudgeResult.channel === "mock_preview" ? "Demo Preview" : nudgeResult.channel}</span>
              <span className="text-[10px] font-normal text-teal-700">{nudgeResult.recipient}</span>
            </div>
            <p className="leading-relaxed text-slate-700">{nudgeResult.message}</p>
          </div>
        )}
      </div>
    </div>
  );
}
