"use client";

import { ReferenceTemplate, RepTracePoint, TemplateMatch } from "@/lib/types";
import { matchTone } from "@/lib/templateMatch";

interface Props {
  template: ReferenceTemplate | null;
  matches: TemplateMatch[];
  /** Phase-normalised trace of the most recent rep, drawn over the reference curve. */
  lastTrace?: RepTracePoint[] | null;
  refMode: boolean;
  /** True while recording or when no real frame source (camera / preset) is active. */
  referenceDisabled?: boolean;
  referenceDisabledReason?: string;
  onRecordReference: () => void;
  onCancelReference: () => void;
}

const TONE_TEXT = {
  good: "text-[#15803d]",
  warn: "text-[#b45309]",
  bad: "text-[#b91c1c]",
} as const;

const TONE_STROKE = {
  good: "#15803d",
  warn: "#b45309",
  bad: "#b91c1c",
} as const;

function fmtDate(ts?: number): string {
  if (!ts) return "just now";
  return new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Reference curve (dashed grey) vs the last captured rep (solid, coloured by score). */
function CurvePlot({
  template,
  lastTrace,
  color,
}: {
  template: ReferenceTemplate;
  lastTrace?: RepTracePoint[] | null;
  color: string;
}) {
  const W = 640;
  const H = 170;
  const pad = 8;
  const mine = lastTrace ?? [];
  const peak = Math.max(
    template.peak,
    ...template.points.map((p) => p[1]),
    ...(mine.length ? mine.map((p) => p.angle) : [0])
  );
  const yMax = Math.max(20, peak * 1.15);
  const toXY = (phase: number, angle: number): [number, number] => [
    pad + phase * (W - pad * 2),
    H - pad - (angle / yMax) * (H - pad * 2),
  ];
  const refPath = template.points
    .map(([p, a], i) => `${i === 0 ? "M" : "L"}${toXY(p, a).join(",")}`)
    .join(" ");
  const minePath = mine.map((pt, i) => `${i === 0 ? "M" : "L"}${toXY(pt.phase, pt.angle).join(",")}`).join(" ");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Reference vs your rep">
      {[0.33, 0.66].map((f) => (
        <line
          key={f}
          x1={pad}
          x2={W - pad}
          y1={H - pad - f * (H - pad * 2)}
          y2={H - pad - f * (H - pad * 2)}
          stroke="#ececeb"
          strokeWidth={1}
        />
      ))}
      <path d={refPath} fill="none" stroke="#a1a1a6" strokeWidth={2} strokeDasharray="4 3" />
      {mine.length > 1 && <path d={minePath} fill="none" stroke={color} strokeWidth={2.2} />}
      <line x1={pad} x2={W - pad} y1={H - pad} y2={H - pad} stroke="#d4d4d2" strokeWidth={1} />
    </svg>
  );
}

export function ReferenceMatchCard({
  template,
  matches,
  lastTrace,
  refMode,
  referenceDisabled,
  referenceDisabledReason,
  onRecordReference,
  onCancelReference,
}: Props) {
  const last = matches[matches.length - 1];
  const tone = last ? matchTone(last.score) : "warn";

  return (
    <div className="kp-card p-3 space-y-2">
      <div className="flex items-center justify-between">
        <b className="text-[13px]">Reference Standard</b>
        <span className="text-[11px] text-[#86868b]">
          {template ? `recorded ${fmtDate(template.created_at)}` : "not recorded"}
        </span>
      </div>

      {refMode && (
        <div className="rounded-[8px] bg-[#fff7ed] border border-[#fed7aa] px-2.5 py-2 text-[12px] text-[#9a3412]">
          <b>Recording reference.</b> Perform one clean rep at a comfortable speed.
          <button type="button" onClick={onCancelReference} className="ml-2 underline">
            cancel
          </button>
        </div>
      )}

      {!template && !refMode && (
        <>
          <p className="text-[12px] text-[#555] m-0">
            Record one clean rep to set the standard. Every later rep is compared against it, and the
            deviation is what the agent uses to adapt your plan.
          </p>
          <button
            type="button"
            onClick={onRecordReference}
            disabled={referenceDisabled}
            className="kp-btn w-full !py-1.5 !text-[13px]"
          >
            Record reference rep
          </button>
          {referenceDisabled && (
            <p className="text-[11px] text-[#86868b] m-0">
              {referenceDisabledReason ?? "Unavailable in Simulated Pose — record from the camera or a preset video."}
            </p>
          )}
        </>
      )}

      {template && (
        <>
          <div className="flex items-baseline gap-2">
            <b className={`text-[26px] leading-none ${last ? TONE_TEXT[tone] : "text-[#1d1d1f]"}`}>
              {last ? `${Math.round(last.score)}%` : "—"}
            </b>
            <span className="text-[12px] text-[#86868b]">
              {last
                ? `match · shape gap ${last.maeDeg.toFixed(1)}° · peak ${last.peakGapDeg > 0 ? "+" : ""}${last.peakGapDeg.toFixed(0)}°`
                : "match (no rep yet)"}
            </span>
          </div>

          <CurvePlot template={template} lastTrace={lastTrace} color={TONE_STROKE[last ? tone : "warn"]} />

          {last && (
            <p className="text-[12px] text-[#555] m-0 leading-relaxed">
              Biggest gap at <b>{Math.round(last.worstPhasePct)}%</b> of the rep:{" "}
              <b>
                {last.worstDeltaDeg > 0 ? "+" : ""}
                {last.worstDeltaDeg.toFixed(0)}°
              </b>{" "}
              {last.worstDeltaDeg > 0 ? "deeper than reference" : "shallower than reference"} ·{" "}
              {last.durationRatio > 1.25 ? "slower" : last.durationRatio < 0.8 ? "faster" : "matched"} pace
              {Math.abs(last.peakGapDeg) >= 5 && (
                <>
                  {" "}
                  · peak <b>{Math.abs(last.peakGapDeg).toFixed(0)}°</b>{" "}
                  {last.peakGapDeg > 0 ? "above" : "below"} reference
                </>
              )}
            </p>
          )}

          <div className="text-[11px] text-[#86868b]">
            Reference: {template.points.length} points · {template.duration_sec.toFixed(1)} s · peak{" "}
            {Math.round(template.peak)}° · view {template.view}
          </div>

          {matches.length > 1 && (
            <div className="text-[11px] text-[#86868b]">Reps: {matches.map((m) => `${Math.round(m.score)}%`).join(" · ")}</div>
          )}

          <button
            type="button"
            onClick={onRecordReference}
            disabled={referenceDisabled}
            className="kp-btn-ghost w-full !py-1 !text-[12px]"
          >
            Re-record reference
          </button>
        </>
      )}
    </div>
  );
}
