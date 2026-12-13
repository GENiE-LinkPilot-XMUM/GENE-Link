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
      exercise: item.exercise ? EXERCISES[item.exercise].shortName : "Rehab",
    };
  });

  if (data.length === 0) {
    return (
      <div className="h-60 flex items-center justify-center rounded-[10px] bg-[#f6f6f4] text-[13px] text-[#86868b]">
        Complete a session in Rehab to plot ROM progression.
      </div>
    );
  }

  return (
    <div className="h-60 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 16, left: -14, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e5e3" />
          <XAxis dataKey="label" tick={{ fontSize: 12, fill: "#86868b" }} />
          <YAxis domain={[0, 100]} unit="°" tick={{ fontSize: 12, fill: "#86868b" }} />
          <Tooltip
            contentStyle={{
              borderRadius: "8px",
              border: "1px solid #ddd",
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
              val === "peakAngle" ? "Achieved Peak ROM (°)" : "Phase Cap (°)"
            }
          />
          <Line
            type="monotone"
            dataKey="safeCap"
            stroke="#d97706"
            strokeWidth={2}
            strokeDasharray="6 4"
            dot={false}
          />
          <Line
            type="monotone"
            dataKey="peakAngle"
            stroke="#1d1d1f"
            strokeWidth={2.5}
            dot={{ r: 4, fill: "#16a34a", strokeWidth: 2, stroke: "#fff" }}
            activeDot={{ r: 6 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
