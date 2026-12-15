"use client";

import { useState } from "react";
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
    <div className="kp-card p-4 flex flex-col justify-between gap-4">
      <div className="space-y-3">
        <div className="flex items-baseline justify-between">
          <div>
            <h2 className="text-[15px] font-semibold m-0">Adherence Streak</h2>
            <p className="text-[12px] text-[#86868b] m-0">Weekly consistency goal</p>
          </div>
          <div className="text-right">
            <b className="text-[24px] leading-none">{streakDays}d</b>
            <small className="block text-[11px] text-[#86868b]">active streak</small>
          </div>
        </div>

        {/* Progress bar */}
        <div>
          <div className="flex justify-between text-[12px] text-[#555] mb-1">
            <span>Last 7 days</span>
            <span>
              {completedThisWeek} active days · goal {weeklyGoalDays}
              {completedThisWeek >= weeklyGoalDays ? " ✓" : ` (${pct}%)`}
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#e5e5e3] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#16a34a] transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {/* 7-day strip */}
        <div className="grid grid-cols-7 gap-1 text-center">
          {calendar.map((day) => (
            <div key={day.dateIso} className="flex flex-col items-center gap-1">
              <div
                className={`h-7 w-7 rounded-full flex items-center justify-center text-[12px] font-semibold border ${
                  day.completed
                    ? "bg-[#1d1d1f] border-[#1d1d1f] text-white"
                    : day.isToday
                      ? "bg-[#f6f6f4] border-[#1d1d1f] border-dashed text-[#1d1d1f]"
                      : "bg-[#f6f6f4] border-[#ddd] text-[#86868b]"
                }`}
              >
                {day.completed ? "✓" : day.isToday ? "•" : ""}
              </div>
              <span className={`text-[11px] ${day.isToday ? "font-semibold" : "text-[#86868b]"}`}>
                {day.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Proactive Nudge Demo Trigger */}
      <div className="pt-3 border-t border-[#eee] space-y-2">
        <div className="flex items-center justify-between text-[12px]">
          <span className="font-semibold">Inactivity Nudge Demo</span>
          <div className="inline-flex rounded-[6px] border border-[#ddd] bg-[#f6f6f4] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setChannel("telegram")}
              className={`px-2 py-0.5 rounded-[4px] ${
                channel === "telegram" ? "bg-white text-[#1d1d1f] font-medium" : "text-[#86868b]"
              }`}
            >
              Telegram
            </button>
            <button
              type="button"
              onClick={() => setChannel("email")}
              className={`px-2 py-0.5 rounded-[4px] ${
                channel === "email" ? "bg-white text-[#1d1d1f] font-medium" : "text-[#86868b]"
              }`}
            >
              SMTP
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSendNudge}
          disabled={sending}
          className="kp-btn w-full !py-2 !text-[13px]"
        >
          {sending ? "Sending..." : `Trigger ${channel === "telegram" ? "Telegram" : "Email"} Reminder`}
        </button>

        {nudgeResult && (
          <div className={`rounded-[8px] bg-[#f6f6f4] border-l-4 p-2.5 text-[12px] text-[#555] ${nudgeResult.delivered === false ? "border-l-[#d97706]" : "border-l-[#16a34a]"}`}>
            <div className="font-semibold text-[#1d1d1f] mb-0.5">
              {nudgeResult.delivered === false ? "Preview only" : `Sent via ${nudgeResult.channel}`} · {nudgeResult.recipient}
            </div>
            <p className="m-0">{nudgeResult.message}</p>
            {nudgeResult.delivered === false && (
              <p className="m-0 mt-1 text-[#b45309]">
                Not delivered: {nudgeResult.detail ?? "no channel configured"}.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
