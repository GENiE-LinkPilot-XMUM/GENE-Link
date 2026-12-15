"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExcuseKind, fetchToday, saveSchedule, sendExcuse, TodayStatus } from "@/lib/api";
import { emitCoachCue } from "@/lib/voiceCoach";

const STATUS_TEXT: Record<TodayStatus["status"], string> = {
  rest: "Rest day: training paused for safety.",
  unscheduled: "Pick a daily time so training becomes a habit.",
  done: "Done for today. Nice.",
  upcoming: "Coming up today.",
  due: "It's time. Start now?",
  overdue: "Slot passed. Not today? Tell the fish why.",
};

const EXCUSES: { kind: ExcuseKind; label: string }[] = [
  { kind: "no_time", label: "No time" },
  { kind: "tired", label: "Too tired" },
  { kind: "forgot", label: "Forgot" },
  { kind: "pain", label: "It hurts" },
];

/** Fixed daily slot + excuse handling. Pain always routes to rest, never to "push through". */
export function ScheduleCard({ patientId, week }: { patientId: string; week: number }) {
  const [today, setToday] = useState<TodayStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const [slot, setSlot] = useState("19:00");
  const [anchor, setAnchor] = useState("after dinner");
  const [pain, setPain] = useState(3);
  const [reply, setReply] = useState("");
  const lastStatus = useRef<TodayStatus["status"] | null>(null);
  const dirtyRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const t = await fetchToday(patientId, week);
      // announce only on the transition into "due", not on every 60 s refresh
      if (t.status === "due" && lastStatus.current !== "due") emitCoachCue("guide", STATUS_TEXT.due);
      lastStatus.current = t.status;
      setToday(t);
      setOffline(false);
      // Do not clobber unsaved edits while the user is typing in the schedule inputs.
      if (t.schedule && !dirtyRef.current) {
        setSlot(t.schedule.slot);
        setAnchor(t.schedule.anchor);
      }
    } catch {
      setOffline(true);
    }
  }, [patientId, week]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 60_000);
    const onModeChange = () => refresh();
    window.addEventListener("kinepilot-mode-change", onModeChange);
    return () => {
      clearInterval(id);
      window.removeEventListener("kinepilot-mode-change", onModeChange);
    };
  }, [refresh]);

  const save = async () => {
    try {
      const updated = await saveSchedule(patientId, slot, anchor.trim().slice(0, 40));
      dirtyRef.current = false;
      setToday(updated);
      setOffline(false);
      setReply(`Locked in: every day at ${slot}${anchor ? `, ${anchor}` : ""}.`);
      window.dispatchEvent(new Event("kp:focus-changed"));
    } catch {
      setReply("Could not save. Is the backend running?");
    }
  };

  const excuse = async (kind: ExcuseKind) => {
    try {
      const r = await sendExcuse(patientId, kind, kind === "pain" ? pain : undefined, week);
      setReply(r.message);
      emitCoachCue("agent", r.message, r.safety_alert);
      window.dispatchEvent(new Event("kp:focus-changed")); // Focus Lock card re-reads its state
      await refresh();
    } catch {
      setReply("Could not reach the backend.");
    }
  };

  if (offline) {
    return (
      <div className="kp-card p-4 text-[13px] text-[#86868b]">
        Daily schedule needs the backend (python server.py).
      </div>
    );
  }
  if (!today) return null;

  const plan = today.plan;
  const canExcuse = today.status === "due" || today.status === "overdue" || today.status === "upcoming";

  return (
    <div className="kp-card p-4 space-y-3">
      <div className="flex items-baseline justify-between">
        <h3 className="text-[14px] font-semibold m-0">Daily Training Time</h3>
        {today.schedule && <span className="text-[12px] text-[#86868b]">{today.status}</span>}
      </div>
      <p className="text-[13px] m-0">{STATUS_TEXT[today.status]}</p>
      {today.status !== "rest" && (
        <p className="text-[12px] text-[#86868b] m-0">
          {plan.exercise.replace("_", " ")} · {plan.target_reps} reps × 2 · ≤ {plan.max_flexion_deg}° · ~{today.minutes} min
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <label className="flex items-center gap-1">
          At
          <input type="time" value={slot} onChange={(e) => { dirtyRef.current = true; setSlot(e.target.value); }}
            className="border rounded px-1 py-0.5" aria-label="Daily training time" />
        </label>
        <input value={anchor} maxLength={40} onChange={(e) => { dirtyRef.current = true; setAnchor(e.target.value); }}
          placeholder="after dinner" className="border rounded px-1 py-0.5 flex-1 min-w-[110px]"
          aria-label="Habit it follows" />
        <button type="button" onClick={save} className="kp-btn px-2 py-0.5 rounded border">Save</button>
      </div>

      {canExcuse && today.schedule && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {EXCUSES.map((x) => (
              <button key={x.kind} type="button" onClick={() => excuse(x.kind)}
                className="text-[12px] px-2 py-0.5 rounded-full border">
                {x.label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-[12px] text-[#86868b]">
            Pain if it hurts: {pain}/10
            <input type="range" min={0} max={10} value={pain} onChange={(e) => setPain(Number(e.target.value))} />
          </label>
        </div>
      )}
      {reply && <p role="status" className="text-[13px] m-0 border-l-2 pl-2">{reply}</p>}
    </div>
  );
}
