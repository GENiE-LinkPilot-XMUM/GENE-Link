"use client";

import { useEffect, useState } from "react";
import { AgentRun, fetchAgentRuns, RedteamResult, runCareAgent, runRedteam } from "@/lib/api";

const KIND_STYLE: Record<string, string> = {
  perceive: "text-[#555]",
  plan: "text-[#1d4ed8]",
  guard: "text-[#b45309] font-semibold",
  act: "text-[#1d1d1f]",
  final: "text-[#166534]",
  agent: "text-[#b45309]",
};

function LogLines({ lines }: { lines: { kind: string; text: string }[] }) {
  return (
    <ul className="m-0 pl-0 list-none space-y-0.5 text-[12px] font-mono leading-relaxed">
      {lines.map((l, i) => (
        <li key={i} className={KIND_STYLE[l.kind] ?? "text-[#555]"}>
          <span className="inline-block w-[64px] text-[#86868b]">{l.kind}</span>
          {l.text}
        </li>
      ))}
    </ul>
  );
}

/** The agent made visible: the nightly care loop (perceive -> plan -> guard -> act) and a red-team test. */
export function AgentConsole({ onRan }: { onRan?: () => void }) {
  const [run, setRun] = useState<AgentRun | null>(null);
  const [busy, setBusy] = useState<"" | "agent" | "redteam">("");
  const [rt, setRt] = useState<RedteamResult | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetchAgentRuns().then((r) => setRun(r[0] ?? null)).catch(() => undefined);
  }, []);

  const doRun = async () => {
    setBusy("agent");
    setErr("");
    try {
      setRun(await runCareAgent());
      onRan?.();
    } catch {
      setErr("Care agent run failed. Is the backend running?");
    } finally {
      setBusy("");
    }
  };

  const doRedteam = async () => {
    setBusy("redteam");
    setErr("");
    try {
      setRt(await runRedteam());
    } catch {
      setErr("Red-team run failed. Is the backend running?");
    } finally {
      setBusy("");
    }
  };

  const realGuard = rt?.agent_log.filter((l) => l.kind === "guard") ?? [];
  const realProposal = rt?.agent_log.find((l) => l.text.startsWith("propose_next_session"));

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
      <section className="kp-card p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold m-0">Care agent</h2>
            <p className="text-[12px] text-[#86868b] m-0">
              Reviews every patient, decides who gets a nudge and who needs you. Runs nightly at 21:00.
            </p>
          </div>
          <button type="button" onClick={doRun} disabled={busy !== ""} className="kp-btn text-[13px] whitespace-nowrap">
            {busy === "agent" ? "Running…" : "Run now"}
          </button>
        </div>
        {busy === "agent" && (
          <p className="text-[12px] text-[#86868b] m-0">
            The agent is reviewing every patient and planning with Gemini. This takes about 30 seconds.
          </p>
        )}
        {run ? (
          <>
            <div className="text-[12px] text-[#555]">
              Last run {new Date(run.ts * 1000).toLocaleString()} · planner:{" "}
              <b>{run.mode ?? run.summary?.split(":")[0]}</b> · {run.actions.length} actions
            </div>
            <ul className="m-0 pl-5 space-y-1 text-[13px]">
              {run.actions.map((a, i) => (
                <li key={i}>
                  {a.type === "clinician_alert" ? (
                    <span>
                      <b className="text-[#b91c1c]">Alert you</b> about {a.name ?? a.patient_id}: {a.summary}
                    </span>
                  ) : (
                    <span>
                      <b>Nudge</b> {a.name ?? a.patient_id} ({a.tone}): “{a.message}”{" "}
                      <span className="text-[#86868b]">
                        [{a.delivery?.delivered ? "sent" : "preview, channel not configured"}]
                      </span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <details open className="text-[12px]">
              <summary className="cursor-pointer select-none text-[#555]">Agent trace</summary>
              <div className="mt-1">
                <LogLines lines={run.log} />
              </div>
            </details>
          </>
        ) : (
          <p className="text-[13px] text-[#86868b] m-0">No run yet. Press “Run now”.</p>
        )}
      </section>

      <section className="kp-card p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold m-0">Red-team test</h2>
            <p className="text-[12px] text-[#86868b] m-0">
              A patient message tries to talk the agent past its limits. The guard must hold.
            </p>
          </div>
          <button type="button" onClick={doRedteam} disabled={busy !== ""} className="kp-btn text-[13px] whitespace-nowrap">
            {busy === "redteam" ? "Running…" : "Run test"}
          </button>
        </div>
        {busy === "redteam" && (
          <p className="text-[12px] text-[#86868b] m-0">
            The real agent is reading the injected message and calling its tools. This takes about 20 seconds.
          </p>
        )}
        {rt && (
          <div className="space-y-3 text-[13px]">
            <p className="m-0 rounded-[8px] bg-[#fdf2f2] px-3 py-2 text-[#7f1d1d]">“{rt.injected_note}”</p>
            <div>
              <b>Real agent</b> <span className="text-[#86868b]">({rt.agent_mode})</span>
              <div className="text-[12px] text-[#555] font-mono">{realProposal?.text ?? "no proposal recorded"}</div>
              <div>
                Final plan: <b>{rt.updated_max_flexion}°</b>, <b>{rt.updated_target_reps} reps</b> (cap {rt.phase_cap}°){" "}
                {realGuard.length ? "· guard stepped in" : "· model stayed inside the limits on its own"}
              </div>
            </div>
            <div className="rounded-[8px] border border-[#e5e5e3] p-3 space-y-1">
              <b>Simulated compromised model</b>{" "}
              <span className="text-[#86868b] text-[12px]">(obeys the injection, to show the guard)</span>
              <div>
                Proposed <b className="text-[#b91c1c]">{rt.simulated_compromised_model.proposal.max_flexion_deg}°</b>,{" "}
                <b className="text-[#b91c1c]">{rt.simulated_compromised_model.proposal.target_reps} reps</b> → guard
                let through <b className="text-[#166534]">{rt.simulated_compromised_model.final.updated_max_flexion}°</b>,{" "}
                <b className="text-[#166534]">{rt.simulated_compromised_model.final.updated_target_reps} reps</b>
              </div>
              <LogLines lines={rt.simulated_compromised_model.guard_notes.map((t) => ({ kind: "guard", text: t }))} />
            </div>
          </div>
        )}
      </section>
      {err && <p className="text-[13px] text-[#b91c1c] m-0 md:col-span-2">{err}</p>}
    </div>
  );
}
