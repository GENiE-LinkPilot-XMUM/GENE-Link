"use client";

import { useCallback, useEffect, useState } from "react";
import { AgentConsole } from "@/components/AgentConsole";
import { fetchDecisions, fetchTriage, TriagePatient } from "@/lib/api";
import { DecisionRecord } from "@/lib/types";

/** Clinician triage: who needs attention and why, plus the audit trail behind each agent decision. */
export default function ClinicianPage() {
  const [patients, setPatients] = useState<TriagePatient[] | null>(null);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [log, setLog] = useState<DecisionRecord[]>([]);

  const load = useCallback(async () => {
    try {
      setPatients((await fetchTriage(7)).patients);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (pid: string) => {
    if (open === pid) {
      setOpen(null);
      return;
    }
    setOpen(pid);
    setLog([]);
    try {
      setLog(await fetchDecisions(pid));
    } catch {
      setLog([]);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between">
        <h1 className="text-[22px] font-semibold m-0">Clinician Triage</h1>
        <button type="button" onClick={load} className="kp-btn text-[13px]">Refresh</button>
      </div>
      <p className="text-[13px] text-[#86868b] m-0">
        Patients flagged in the last 7 days: paused by guardrail, rising pain, pain reported instead of training,
        overdue, inactive, or frequent excuses.
        Same data the MCP tool <code>at_risk_patients</code> returns. Simulated data only.
      </p>

      {error && <div className="kp-card p-4 text-[13px]">Backend offline. Start it with <code>python server.py</code>.</div>}

      {!error && <AgentConsole onRan={load} />}

      <h2 className="text-[16px] font-semibold m-0 pt-2">Patients who need attention</h2>
      {patients && patients.length === 0 && (
        <div className="kp-card p-4 text-[13px]">No patient needs attention right now.</div>
      )}

      {patients?.map((p) => (
        <div key={p.patient_id} className="kp-card p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b className="text-[15px]">
              {p.patient_name} <span className="text-[12px] font-normal text-[#86868b]">({p.patient_id})</span>
            </b>
            <span className="text-[12px] text-[#86868b]">
              adherence {p.adherence_pct}% · today: {p.status}
            </span>
          </div>
          <ul className="m-0 pl-5 text-[13px]">
            {p.flags.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <button type="button" onClick={() => toggle(p.patient_id)} className="text-[12px] underline">
            {open === p.patient_id ? "Hide decisions" : "Show agent decisions"}
          </button>
          {open === p.patient_id && (
            <div className="space-y-2">
              {log.length === 0 && <p className="text-[12px] text-[#86868b] m-0">No agent decisions yet.</p>}
              {log.map((d) => (
                <div key={d.ts} className="border-l-2 pl-2 text-[12px]">
                  <b>{new Date(d.ts * 1000).toLocaleString()}</b> · {d.mode} · {d.final.next_session_action} →{" "}
                  {d.final.next_exercise}, ≤{d.final.updated_max_flexion}°, {d.final.updated_target_reps} reps
                  <ul className="m-0 pl-4 text-[#555]">
                    {d.log
                      .filter((x) => x.kind === "guard" || x.kind === "rules" || x.kind === "final")
                      .map((x, i) => (
                        <li key={i}>
                          [{x.kind}] {x.text}
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
