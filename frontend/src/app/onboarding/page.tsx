"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { getApiModePreference, syncProfile, uploadMedicalRecordPdf } from "@/lib/api";
import { EXERCISES, getPhaseForWeek } from "@/lib/exercises";
import { loadLocalState } from "@/lib/mockEngine";
import { PatientProfile } from "@/lib/types";

const SAMPLE_PRESETS = [
  {
    label: "Simulated Case A · Post-Op Week 2 (Early Protection)",
    fileName: "Simulated_ACL_Week2_Left_Discharge.pdf",
    week: 2,
    lines: [
      "SIMULATED ACL RECONSTRUCTION DISCHARGE SUMMARY (DEMO ONLY)",
      "Patient Name: Alex Tan (Simulated)",
      "Post-op Week: 2",
      "Surgical Side: Left",
      "Graft Type: Hamstring Autograft (Left ACL-R)",
      "- Early protection phase: gentle SLR without extension lag",
      "- Avoid deep knee flexion and pivoting",
    ],
  },
  {
    label: "Simulated Case B · Post-Op Week 4 (Controlled ROM)",
    fileName: "Simulated_ACL_Week4_Left_Discharge.pdf",
    week: 4,
    lines: [
      "SIMULATED ACL RECONSTRUCTION DISCHARGE SUMMARY (DEMO ONLY)",
      "Patient Name: Alex Tan (Simulated)",
      "Post-op Week: 4",
      "Surgical Side: Left",
      "Graft Type: Hamstring Autograft (Left ACL-R)",
      "- Controlled ROM phase: track knee over toes during mini squats",
      "- No pivoting, jumping, or open-chain heavy resistance",
    ],
  },
  {
    label: "Simulated Case C · Post-Op Week 7 (Progressive Load)",
    fileName: "Simulated_ACL_Week7_Right_Patellar.pdf",
    week: 7,
    lines: [
      "SIMULATED ACL RECONSTRUCTION DISCHARGE SUMMARY (DEMO ONLY)",
      "Patient Name: Jordan Lim (Simulated)",
      "Post-op Week: 7",
      "Surgical Side: Right",
      "Graft Type: BTB Patellar Tendon Autograft (Right ACL-R)",
      "- Progressive loading phase: monitor anterior knee pain during squats",
      "- Stop if sharp pain or swelling increases",
    ],
  },
];

/** Build a minimal valid PDF 1.4 file in memory so server.py's pypdf extractor parses one-click cases for real. */
function buildSimulatedPdfFile(lines: string[], fileName: string): File {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream =
    "BT\n/F1 12 Tf\n50 750 Td\n16 TL\n" +
    lines.map((line, i) => (i === 0 ? `(${esc(line)}) Tj` : `T* (${esc(line)}) Tj`)).join("\n") +
    "\nET\n";
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new File([pdf], fileName, { type: "application/pdf" });
}

export default function OnboardingPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [profile, setProfile] = useState<PatientProfile | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sourceTag, setSourceTag] = useState<"live" | "mock" | null>(null);
  const [parserTag, setParserTag] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [selectedFileName, setSelectedFileName] = useState("");

  useEffect(() => {
    let alive = true;
    setProfile(loadLocalState().profile);
    syncProfile().then((p) => {
      if (alive) setProfile(p);
    });
    return () => {
      alive = false;
    };
  }, []);

  const processFile = async (file: File, weekHint?: number) => {
    setUploading(true);
    setFallbackNotice(null);
    setSelectedFileName(file.name);
    try {
      const res = await uploadMedicalRecordPdf(file, weekHint);
      setProfile(res.profile);
      setSourceTag(res.source);
      setParserTag(res.parser);
      if (res.source === "mock" && getApiModePreference() !== "mock") {
        setFallbackNotice("Backend was unreachable or rejected the file — parsed locally (not saved to server DB).");
      }
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) processFile(file);
  };

  const handleRunSample = (sample: (typeof SAMPLE_PRESETS)[number]) => {
    const validPdf = buildSimulatedPdfFile(sample.lines, sample.fileName);
    processFile(validPdf, sample.week);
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
          {fallbackNotice && (
            <p role="status" className="text-[12px] text-[#b45309] bg-[#fffbeb] border border-[#fde68a] rounded-[8px] px-2.5 py-2 m-0">
              {fallbackNotice}
            </p>
          )}
        </div>

        <div className="kp-card p-4 space-y-2">
          <h2 className="text-[14px] font-semibold m-0">One-Click Simulated Cases</h2>
          <div className="space-y-2">
            {SAMPLE_PRESETS.map((sample) => (
              <button
                key={sample.fileName}
                type="button"
                disabled={uploading}
                onClick={() => handleRunSample(sample)}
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
