"use client";

import {
  CartesianGrid,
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

export function RomTrendChart({ history }: Props) {
  const data = history.map((item, idx) => {
    const d = new Date(item.ts * 1000);
    const cap = item.cap_flex ?? getPhaseForWeek(item.week).max_flexion_deg;
    return {
      label: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) || `S${idx + 1}`,
      peakAngle: Math.round(item.max_flex),
      safeCap: cap,
      pain: item.pain,
      exercise: item.exercise ? EXERCISES[item.exercise].shortName : "Rehab",
      reps: `${item.reps}/${item.target}`,
      action: item.action,
    };
  });

  if (data.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 text-sm text-slate-500">
        Complete your first rehab session to plot ROM progression.
      </div>
    );
  }

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 10, right: 16, left: -12, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="label" tick={{ fontSize: 12, fill: "#64748b" }} />
          <YAxis
            domain={[0, 100]}
            unit="°"
            tick={{ fontSize: 12, fill: "#64748b" }}
          />
          <Tooltip
            contentStyle={{
              borderRadius: "10px",
              border: "1px solid #e2e8f0",
              fontSize: "12px",
            }}
            formatter={(value: number, name: string) => [
              `${value}°`,
              name === "peakAngle" ? "Achieved Peak Angle" : "Phase Safety Cap",
            ]}
          />
          <Legend
            wrapperStyle={{ fontSize: "12px" }}
            formatter={(val) =>
              val === "peakAngle" ? "Achieved Peak ROM (°)" : "Phase Safety Cap (°)"
            }
          />
          <Line
            type="monotone"
            dataKey="safeCap"
            stroke="#f59e0b"
            strokeWidth={2}
            strokeDasharray="6 4"
            dot={false}
          />
          <Line
            type="monotone"
            dataKey="peakAngle"
            stroke="#0d9488"
            strokeWidth={3}
            dot={{ r: 4, fill: "#0d9488", strokeWidth: 2, stroke: "#fff" }}
            activeDot={{ r: 6 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
