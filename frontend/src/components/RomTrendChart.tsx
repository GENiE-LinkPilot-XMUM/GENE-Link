"use client";

import {
  CartesianGrid,
  LabelList,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { EXERCISES, getPhaseForWeek } from "@/lib/exercises";
import { SessionHistoryItem } from "@/lib/types";

interface Props {
  history: SessionHistoryItem[];
}

// Validated with the dataviz skill's validator (light surface #fff): CVD dE 26.6, normal dE 35.2.
// The cap orange is under 3:1 on white, so both lines carry direct end labels and the cap is also dashed.
const PEAK = "#257de0";
const CAP = "#f47230";
const INK = "#191919";
const INK_2 = "#666666";

export function RomTrendChart({ history }: Props) {
  const seen: Record<string, number> = {};
  const data = history.map((item, idx) => {
    const d = new Date(item.ts * 1000);
    const cap = item.cap_flex ?? getPhaseForWeek(item.week).max_flexion_deg;
    const day = d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) || `S${idx + 1}`;
    seen[day] = (seen[day] ?? 0) + 1;
    return {
      label: seen[day] > 1 ? `${day} #${seen[day]}` : day, // two sessions on one day stay apart
      peakAngle: Math.round(item.max_flex),
      safeCap: cap,
      exercise: item.exercise ? EXERCISES[item.exercise].shortName : "Rehab",
    };
  });

  if (data.length === 0) {
    return (
      <div className="h-60 flex items-center justify-center rounded-[10px] bg-[#f6f6f4] text-[13px] text-[#86868b]">
        Finish a session on Train to see your range of motion here.
      </div>
    );
  }

  // The finding leads: how far the peak moved, and whether it ever crossed the safe cap.
  const first = data[0].peakAngle;
  const last = data[data.length - 1].peakAngle;
  const over = data.filter((p) => p.peakAngle > p.safeCap).length;
  const delta = last - first;
  const finding =
    data.length < 2
      ? `First session: peak ${last}°.`
      : `Peak ${delta >= 0 ? "up" : "down"} ${Math.abs(delta)}° over ${data.length} sessions, ` +
        (over === 0 ? "never above the safe cap." : `above the safe cap ${over}×.`);
  const lastIdx = data.length - 1;
  const endLabel = (text: (v: number) => string, color: string, dy: number) =>
    function EndLabel(props: { x?: number | string; y?: number | string; index?: number; value?: number | string }) {
      if (props.index !== lastIdx) return null;
      return (
        <text x={Number(props.x) + 8} y={Number(props.y) + dy} fill={color} fontSize={12} fontWeight={600}>
          {text(Number(props.value))}
        </text>
      );
    };

  return (
    <div className="space-y-2">
      <p className="m-0 text-[15px] font-medium text-[#191919]">{finding}</p>
      <div className="h-60 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 92, left: -14, bottom: 4 }}>
            <CartesianGrid vertical={false} stroke="#ececea" />
            <XAxis dataKey="label" tick={{ fontSize: 12, fill: INK_2 }} tickLine={false} axisLine={{ stroke: "#d4d4d2" }} />
            <YAxis domain={[0, 100]} unit="°" tick={{ fontSize: 12, fill: INK_2 }} tickLine={false} axisLine={false} />
            <Tooltip
              cursor={{ stroke: "#c8c8c6", strokeWidth: 1 }}
              contentStyle={{ borderRadius: "8px", border: "1px solid #ddd", fontSize: "12px", color: INK }}
              formatter={(value: number, name: string) => [
                `${value}°`,
                name === "peakAngle" ? "Your peak angle" : "Safe cap for this phase",
              ]}
            />
            <Legend
              wrapperStyle={{ fontSize: "12px", color: INK_2 }}
              formatter={(val) => (
                <span style={{ color: INK_2 }}>{val === "peakAngle" ? "Your peak angle" : "Safe cap (changes by phase)"}</span>
              )}
            />
            {/* a cap changes in steps between phases, so it is drawn as a step, not a curve */}
            <Line type="stepAfter" dataKey="safeCap" stroke={CAP} strokeWidth={2} strokeDasharray="6 4" dot={false}
              isAnimationActive={false}>
              <LabelList dataKey="safeCap" content={endLabel((v) => `cap ${v}°`, INK_2, -6)} />
            </Line>
            <Line type="monotone" dataKey="peakAngle" stroke={PEAK} strokeWidth={2} isAnimationActive={false}
              dot={{ r: 4, fill: PEAK, strokeWidth: 2, stroke: "#ffffff" }} activeDot={{ r: 6, stroke: "#ffffff", strokeWidth: 2 }}>
              <LabelList dataKey="peakAngle" content={endLabel((v) => `you ${v}°`, INK, 14)} />
            </Line>
          </LineChart>
        </ResponsiveContainer>
      </div>
      <details className="text-[12px] text-[#666666]">
        <summary className="cursor-pointer select-none">Show the numbers</summary>
        <div className="overflow-x-auto">
          <table className="mt-1 w-full text-left">
            <thead>
              <tr><th className="pr-3 font-medium">Date</th><th className="pr-3 font-medium">Exercise</th>
                <th className="pr-3 font-medium">Peak</th><th className="font-medium">Safe cap</th></tr>
            </thead>
            <tbody>
              {data.map((p, i) => (
                <tr key={i}><td className="pr-3">{p.label}</td><td className="pr-3">{p.exercise}</td>
                  <td className="pr-3">{p.peakAngle}°</td><td>{p.safeCap}°</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
