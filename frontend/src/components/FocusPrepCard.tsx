"use client";

import { useEffect, useState } from "react";
import { checkActivity, fetchFocus, fetchPrep, FocusCheckResult, FocusState, TomorrowPrep } from "@/lib/api";

/** Focus lock (entertainment waits until today's session is done) and tomorrow's prep. Server decides both. */
export function FocusPrepCard({ patientId, week }: { patientId: string; week: number }) {
  const [focus, setFocus] = useState<FocusState | null>(null);
  const [prep, setPrep] = useState<TomorrowPrep | null>(null);
  const [activity, setActivity] = useState("");
  const [check, setCheck] = useState<FocusCheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [prepBusy, setPrepBusy] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const load = () => {
      fetchFocus(patientId, week)
        .then((f) => {
          setFocus(f);
          setOffline(false);
        })
        .catch(() => setOffline(true));
      fetchPrep(patientId).then(setPrep).catch(() => undefined);
    };
    load();
    window.addEventListener("kp:focus-changed", load);
    window.addEventListener("kinepilot-mode-change", load);
    return () => {
      window.removeEventListener("kp:focus-changed", load);
      window.removeEventListener("kinepilot-mode-change", load);
    };
  }, [patientId, week]);

  async function ask() {
    if (!activity.trim()) return;
    setBusy(true);
    try {
      setCheck(await checkActivity(patientId, activity.trim(), week));
    } catch {
      setOffline(true);
    } finally {
      setBusy(false);
    }
  }

  async function refreshPrep() {
    setPrepBusy(true);
    try {
      setPrep(await fetchPrep(patientId, true));
    } catch {
      setOffline(true);
    } finally {
      setPrepBusy(false);
    }
  }

  if (offline && !focus) {
    return <div className="kp-card p-4 text-[13px] text-[#86868b]">Focus lock needs the backend.</div>;
  }

  return (
    <div className="kp-card p-4 space-y-3">
      <div className="flex items-baseline justify-between">
        <h3 className="text-[14px] font-semibold m-0">Focus Lock</h3>
        {focus && (
          <span className={`text-[12px] font-semibold ${focus.locked ? "text-[#dc2626]" : "text-[#16a34a]"}`}>
            {focus.locked ? "Locked" : "Open"}
          </span>
        )}
      </div>
      {focus && <p className="text-[13px] m-0">{focus.reason}</p>}
      <div className="flex gap-2 text-[13px]">
        <input value={activity} onChange={(e) => setActivity(e.target.value)} maxLength={80}
          onKeyDown={(e) => e.key === "Enter" && ask()}
          placeholder="What do you want to open? e.g. YouTube" aria-label="Activity to check"
          className="border rounded px-2 py-0.5 flex-1 min-w-0" />
        <button type="button" onClick={ask} disabled={busy} className="kp-btn px-2 py-0.5 rounded border">Check</button>
      </div>
      {check && (
        <p className={`text-[13px] m-0 ${check.blocked ? "text-[#dc2626]" : ""}`}>
          {check.message} <span className="text-[#86868b]">({check.category}, by {check.labelled_by})</span>
        </p>
      )}

      <div className="border-t pt-3 space-y-1">
        <div className="flex items-baseline justify-between">
          <h3 className="text-[14px] font-semibold m-0">Tomorrow&apos;s Prep</h3>
          <button type="button" onClick={refreshPrep} disabled={prepBusy} className="text-[12px] underline">
            {prepBusy ? "Working..." : "Prepare now"}
          </button>
        </div>
        {prep ? (
          <>
            <p className="text-[13px] m-0">{prep.message}</p>
            {prep.cues.map((c) => <p key={c} className="text-[13px] m-0">- {c}</p>)}
            {prep.resources.map((r) => (
              <a key={r.url} href={r.url} target="_blank" rel="noopener noreferrer"
                className="block text-[13px] text-[#257de0] underline truncate">{r.title}</a>
            ))}
            {prep.source && <p className="text-[11px] text-[#86868b] m-0">Found by: {prep.source}</p>}
          </>
        ) : (
          <p className="text-[13px] text-[#86868b] m-0">Prepared every night at 21:00.</p>
        )}
      </div>
    </div>
  );
}
