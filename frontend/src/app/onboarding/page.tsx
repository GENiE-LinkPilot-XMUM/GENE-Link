"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { uploadMedicalRecordPdf } from "@/lib/api";
import { EXERCISES, getPhaseForWeek } from "@/lib/exercises";
import { loadLocalState } from "@/lib/mockEngine";
import { PatientProfile } from "@/lib/types";

const SAMPLE_PRESETS = [
  {
    label: "Simulated Case A · Post-Op Week 2 (Early Protection)",
    fileName: "Simulated_ACL_Week2_Left_Discharge.pdf",
    week: 2,
  },
  {
    label: "Simulated Case B · Post-Op Week 4 (Controlled ROM)",
    fileName: "Simulated_ACL_Week4_Left_Discharge.pdf",
    week: 4,
  },
  {
    label: "Simulated Case C · Post-Op Week 7 (Progressive Load)",
    fileName: "Simulated_ACL_Week7_Right_Patellar.pdf",
    week: 7,
  },
];

export default function OnboardingPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [profile, setProfile] = useState<PatientProfile | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sourceTag, setSourceTag] = useState<"live" | "mock" | null>(null);
  const [parserTag, setParserTag] = useState<string | null>(null);
  const [selectedFileName, setSelectedFileName] = useState("");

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
      setParserTag(res.parser);
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleRunSample = (fileName: string, week: number) => {
    const fakePdf = new File(
      [`Simulated ACL Post-Op Discharge Summary — Week ${week} (No real PII/PNC)`],
      fileName,
      { type: "application/pdf" }
    );
    processFile(fakePdf, week);
  };

  if (!profile) {
    return <p className="text-[13px] text-[#86868b]">Loading patient profile...</p>;
  }

  const phase = getPhaseForWeek(profile.post_op_week);

  return (
    <div className="grid grid-cols-1 md:grid-cols-[360px_minmax(0,1fr)] gap-6 items-start">
      {/* Left column: Upload & Simulated Cases */}
      <div className="space-y-4">
        <div className="kp-card p-4 space-y-3">
          <div>
            <h1 className="text-[18px] font-bold m-0">Record Onboarding</h1>
            <p className="text-[13px] text-[#86868b] mt-1 mb-0">
              Upload a simulated ACL discharge PDF to generate phase limits and weekly exercises.
            </p>
          </div>

          <div
            onClick={() => fileInputRef.current?.click()}
            className="cursor-pointer rounded-[10px] border border-dashed border-[#bbb] bg-[#f6f6f4] p-6 text-center hover:border-[#1d1d1f] transition-colors"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <div className="font-semibold text-[14px]">
              {uploading ? "Parsing PDF..." : "Click to Upload Simulated PDF"}
            </div>
            <div className="text-[12px] text-[#86868b] mt-1">
              We read your recovery week and precautions; safe limits come from your phase, not the PDF.
            </div>
            {selectedFileName && (
              <div className="mt-2 text-[12px] font-mono text-[#1d1d1f]">{selectedFileName}</div>
            )}
          </div>

          <p className="text-[12px] text-[#b45309] m-0">
            Simulated records only — never upload real patient PII or confidential medical records.
          </p>
        </div>

        <div className="kp-card p-4 space-y-2">
          <h2 className="text-[14px] font-semibold m-0">One-Click Simulated Cases</h2>
          <div className="space-y-2">
            {SAMPLE_PRESETS.map((sample) => (
              <button
                key={sample.fileName}
                type="button"
                disabled={uploading}
                onClick={() => handleRunSample(sample.fileName, sample.week)}
                className="w-full text-left rounded-[8px] border border-[#ddd] bg-[#f6f6f4] px-3 py-2 text-[13px] hover:bg-[#ecece9] transition-colors cursor-pointer"
              >
                <div className="font-medium text-[#1d1d1f]">{sample.label}</div>
                <div className="text-[11px] text-[#86868b] font-mono">{sample.fileName}</div>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Right column: Parsed Profile & Generated Plan */}
      <div className="kp-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eee] pb-3">
          <div>
            <div className="text-[12px] text-[#86868b]">
              Active Guarded Profile
              {sourceTag ? ` · parsed ${sourceTag === "live" ? "server-side" : "offline"}${parserTag ? ` (${parserTag})` : ""}` : ""}
            </div>
            <h2 className="text-[18px] font-bold m-0 mt-0.5">{profile.patient_name}</h2>
          </div>
          <Link href="/train" className="kp-btn no-underline">
            Start training
          </Link>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="rounded-[8px] bg-[#f6f6f4] p-2.5 text-center">
            <b className="block text-[20px]">Wk {profile.post_op_week}</b>
            <small className="text-[#86868b]">Post-Op</small>
          </div>
          <div className="rounded-[8px] bg-[#f6f6f4] p-2.5 text-center">
            <b className="block text-[20px]">{profile.surgical_side === "L" ? "Left" : "Right"}</b>
            <small className="text-[#86868b]">Surgical Side</small>
          </div>
          <div className="rounded-[8px] bg-[#f6f6f4] p-2.5 text-center">
            <b className="block text-[20px]">{profile.max_flexion_deg}°</b>
            <small className="text-[#86868b]">Max Flexion</small>
          </div>
          <div className="rounded-[8px] bg-[#f6f6f4] p-2.5 text-center">
            <b className="block text-[20px]">{profile.max_slr_deg}°</b>
            <small className="text-[#86868b]">Max SLR</small>
          </div>
        </div>

        <div className="text-[13px] text-[#555] space-y-1">
          <div>
            <b className="text-[#1d1d1f]">Phase:</b> {phase.phase_label}
          </div>
          <div>
            <b className="text-[#1d1d1f]">Graft:</b> {profile.graft_type}
          </div>
          <div>
            <b className="text-[#1d1d1f]">Notes:</b> {profile.clinician_notes}
          </div>
        </div>

        <div>
          <h3 className="text-[14px] font-semibold mt-2 mb-2">Generated Weekly Plan</h3>
          <div className="space-y-2">
            {profile.weekly_plan.map((item, idx) => (
              <div
                key={idx}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#eee] bg-[#f6f6f4] px-3 py-2 text-[13px]"
              >
                <div>
                  <div className="font-semibold text-[#1d1d1f]">{EXERCISES[item.exercise].name}</div>
                  <div className="text-[12px] text-[#555]">{item.focus}</div>
                </div>
                <div className="text-[12px] font-medium text-[#1d1d1f]">
                  {item.sets}×{item.target_reps} reps · ≤{item.max_angle_deg}° · {item.frequency}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-[8px] bg-[#f6f6f4] border-l-4 border-l-[#dc2626] p-3 text-[13px] text-[#555]">
          <b className="text-[#1d1d1f] block mb-1">Guardrail Contraindications</b>
          <ul className="pl-[18px] m-0 space-y-0.5 list-disc">
            {profile.contraindications.map((c, idx) => (
              <li key={idx}>{c}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
