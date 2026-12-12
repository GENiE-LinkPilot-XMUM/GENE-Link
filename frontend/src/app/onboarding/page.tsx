"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  FileText,
  FileUp,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { uploadMedicalRecordPdf } from "@/lib/api";
import { EXERCISES, getPhaseForWeek } from "@/lib/exercises";
import { loadLocalState } from "@/lib/mockEngine";
import { PatientProfile } from "@/lib/types";

const SAMPLE_PRESETS = [
  { label: "Simulated Case A · Post-Op Week 2 (Early Protection)", fileName: "Simulated_ACL_Week2_Left_Discharge.pdf", week: 2 },
  { label: "Simulated Case B · Post-Op Week 4 (Controlled ROM)", fileName: "Simulated_ACL_Week4_Left_Discharge.pdf", week: 4 },
  { label: "Simulated Case C · Post-Op Week 7 (Progressive Load)", fileName: "Simulated_ACL_Week7_Right_Patellar.pdf", week: 7 },
];

export default function OnboardingPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [profile, setProfile] = useState<PatientProfile | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sourceTag, setSourceTag] = useState<"live" | "mock" | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string>("");

  useEffect(() => {
    setProfile(loadLocalState().profile);
  }, []);

  const processFile = async (file: File, weekHint?: number) => {
    setUploading(true);
    setSelectedFileName(file.name);
    try {
      const res = await uploadMedicalRecordPdf(file, weekHint);
      setProfile(res.profile);
      setSourceTag(res.source);
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleRunSimulatedSample = (fileName: string, week: number) => {
    const fakePdf = new File(
      [`Simulated ACL Post-Op Discharge Summary — Week ${week} (No real PII/PNC)`],
      fileName,
      { type: "application/pdf" }
    );
    processFile(fakePdf, week);
  };

  if (!profile) {
    return <div className="max-w-5xl mx-auto h-64 rounded-2xl bg-slate-200/60 animate-pulse" />;
  }

  const phase = getPhaseForWeek(profile.post_op_week);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Clinical Record Onboarding</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Upload a simulated ACL post-op discharge PDF to extract phase angle limits, contraindications, and an initial weekly schedule.
          </p>
        </div>
        <Link
          href="/train"
          className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-700 self-start"
        >
          Proceed to Live Rehab
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>

      {/* Privacy / No-PII Banner */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
        <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
        <div>
          <b>Simulated Records Only (Strict No-PII Policy):</b> Upload only synthetic demo PDFs authored for prototype testing. Never upload real patient medical records or personal confidential information.
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Upload Zone */}
        <div className="lg:col-span-5 space-y-4">
          <div
            onClick={() => fileInputRef.current?.click()}
            className="cursor-pointer rounded-2xl border-2 border-dashed border-slate-300 bg-white p-8 text-center hover:border-teal-500 hover:bg-teal-50/30 transition-colors"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-50 text-teal-600 mb-3">
              <FileUp className="h-6 w-6" />
            </div>
            <h2 className="text-sm font-bold text-slate-900">
              {uploading ? "Parsing Discharge PDF..." : "Click to Upload Simulated Discharge PDF"}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Calls <code className="text-teal-700">POST /api/onboarding</code> (with deterministic fallback)
            </p>
            {selectedFileName && (
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                <FileText className="h-3.5 w-3.5 text-teal-600" />
                {selectedFileName}
              </div>
            )}
          </div>

          {/* One-Click Synthetic Pitch Presets */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
              <Sparkles className="h-3.5 w-3.5 text-teal-600" />
              One-Click Simulated Test Cases (Demo Backup)
            </div>
            <div className="space-y-2">
              {SAMPLE_PRESETS.map((sample) => (
                <button
                  key={sample.fileName}
                  type="button"
                  disabled={uploading}
                  onClick={() => handleRunSimulatedSample(sample.fileName, sample.week)}
                  className="w-full text-left rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-700 hover:border-teal-400 hover:bg-teal-50/50 transition-colors"
                >
                  <div className="font-semibold text-slate-900">{sample.label}</div>
                  <div className="text-[11px] text-slate-500 font-mono mt-0.5">{sample.fileName}</div>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Parsed Profile & Generated Weekly Plan */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                Active Guarded Patient Profile
              </div>
              <h2 className="text-lg font-bold text-slate-900 mt-0.5">{profile.patient_name}</h2>
            </div>
            {sourceTag && (
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
                Parser: {sourceTag === "live" ? "LangGraph Onboarding API" : "Local Demo Parser"}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
              <div className="text-[11px] text-slate-500">Post-Op Week</div>
              <div className="text-base font-bold text-slate-900 mt-0.5">Week {profile.post_op_week}</div>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
              <div className="text-[11px] text-slate-500">Surgical Side</div>
              <div className="text-base font-bold text-slate-900 mt-0.5">
                {profile.surgical_side === "L" ? "Left Knee" : "Right Knee"}
              </div>
            </div>
            <div className="rounded-xl bg-teal-50 border border-teal-100 p-3">
              <div className="text-[11px] text-teal-700">Max Knee Flexion</div>
              <div className="text-base font-bold text-teal-900 mt-0.5">{profile.max_flexion_deg}°</div>
            </div>
            <div className="rounded-xl bg-teal-50 border border-teal-100 p-3">
              <div className="text-[11px] text-teal-700">Max SLR Angle</div>
              <div className="text-base font-bold text-teal-900 mt-0.5">{profile.max_slr_deg}°</div>
            </div>
          </div>

          <div className="text-xs text-slate-600 space-y-1">
            <div>
              <b className="text-slate-800">Protocol Phase:</b> {phase.phase_label}
            </div>
            <div>
              <b className="text-slate-800">Graft Type:</b> {profile.graft_type}
            </div>
            <div>
              <b className="text-slate-800">Clinician Notes:</b> {profile.clinician_notes}
            </div>
          </div>

          {/* Weekly Schedule Table */}
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
              Generated Weekly Plan (Whitelist Enforced)
            </h3>
            <div className="space-y-2">
              {profile.weekly_plan.map((item, idx) => (
                <div
                  key={idx}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-xl border border-slate-200 p-3"
                >
                  <div>
                    <div className="text-sm font-bold text-slate-900">{EXERCISES[item.exercise].name}</div>
                    <div className="text-xs text-slate-500">{item.focus}</div>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-semibold shrink-0">
                    <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-slate-700">
                      {item.sets} × {item.target_reps} reps
                    </span>
                    <span className="rounded-lg bg-teal-50 px-2.5 py-1 text-teal-800">
                      ≤ {item.max_angle_deg}°
                    </span>
                    <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-slate-600">
                      {item.frequency}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Contraindications */}
          <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3.5 text-xs text-rose-900">
            <div className="font-bold mb-1">Safety Guardrail Contraindications</div>
            <ul className="list-disc pl-4 space-y-0.5">
              {profile.contraindications.map((c, idx) => (
                <li key={idx}>{c}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
