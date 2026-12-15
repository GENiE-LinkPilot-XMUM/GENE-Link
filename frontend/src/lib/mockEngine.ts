import { EXERCISES, EXERCISE_ORDER, getPhaseForWeek, normalizeExerciseId } from "./exercises";
import {
  AgentAnalysisResponse,
  AgentLogEntry,
  DashboardSnapshot,
  DecisionRecord,
  ExerciseId,
  NextPlanResponse,
  NudgeDemoResponse,
  PatientProfile,
  SessionHistoryItem,
  SessionReportPayload,
  StreakDay,
} from "./types";

const STORAGE_KEY = "kinepilot_demo_state_v1";

interface LocalDemoState {
  profile: PatientProfile;
  nextPlan: NextPlanResponse;
  history: SessionHistoryItem[];
  decisions: DecisionRecord[];
}

function buildDefaultState(): LocalDemoState {
  const nowSec = Math.floor(Date.now() / 1000);
  const day = 86400;

  const profile: PatientProfile = {
    patient_id: "mock_user_01",
    patient_name: "Alex Tan (Simulated)",
    post_op_week: 4,
    graft_type: "Hamstring Autograft (Left ACL-R)",
    surgical_side: "L",
    max_flexion_deg: 45,
    max_slr_deg: 45,
    contraindications: [
      "No deep squatting beyond 45° knee flexion (Weeks 3–4 cap)",
      "No pivoting, jumping, or open-chain high-load knee extension",
      "Stop progression immediately if VAS pain >= 6/10 or acute effusion occurs",
    ],
    clinician_notes:
      "Simulated discharge record for hackathon demonstration only. Focus on quad activation without extension lag and frontal-plane knee alignment.",
    weekly_plan: [
      {
        exercise: "slr",
        target_reps: 10,
        max_angle_deg: 45,
        sets: 2,
        frequency: "Daily",
        focus: "Lock knee straight (<15° lag) during lift",
      },
      {
        exercise: "mini_squat",
        target_reps: 10,
        max_angle_deg: 45,
        sets: 2,
        frequency: "5x / week",
        focus: "Prevent medial knee valgus; track knee over 2nd toe",
      },
      {
        exercise: "seated_flexion",
        target_reps: 10,
        max_angle_deg: 45,
        sets: 2,
        frequency: "Daily",
        focus: "Smooth controlled flexion to safe ROM cap",
      },
    ],
    source_document: "Simulated_ACL_Week4_Discharge.pdf",
  };

  const history: SessionHistoryItem[] = [
    { ts: nowSec - 6 * day, week: 3, exercise: "slr", reps: 8, target: 8, max_flex: 32, cap_flex: 45, valgus: 0, extension_lag: 2, pain: 3, action: "progress" },
    { ts: nowSec - 5 * day, week: 3, exercise: "mini_squat", reps: 9, target: 10, max_flex: 36, cap_flex: 45, valgus: 2, extension_lag: 0, pain: 3, action: "progress" },
    { ts: nowSec - 4 * day, week: 3, exercise: "seated_flexion", reps: 10, target: 10, max_flex: 39, cap_flex: 45, valgus: 0, extension_lag: 0, pain: 2, action: "progress" },
    { ts: nowSec - 2 * day, week: 4, exercise: "mini_squat", reps: 7, target: 10, max_flex: 43, cap_flex: 45, valgus: 3, extension_lag: 0, pain: 4, action: "downgrade" },
    { ts: nowSec - 1 * day, week: 4, exercise: "slr", reps: 10, target: 10, max_flex: 42, cap_flex: 45, valgus: 0, extension_lag: 1, pain: 2, action: "progress" },
  ];

  const decisions: DecisionRecord[] = [
    {
      ts: nowSec - 1 * day,
      mode: "rules",
      rules: { next_session_action: "progress", updated_max_flexion: 45, updated_target_reps: 10, reason: "ok" },
      proposal: { action: "progress", max_flexion_deg: 45, target_reps: 10, exercise: "mini_squat", reason: "Good SLR control; ready for valgus-guarded mini squats" },
      final: {
        next_session_action: "progress",
        updated_max_flexion: 45,
        updated_target_reps: 10,
        next_exercise: "mini_squat",
        question: "Did you feel any stiffness behind the knee after yesterday's SLR set?",
        coaching_feedback: "Great consistency! Your straight-leg control improved with minimal lag. Next session moves to Mini Squat within your 45° cap—focus on keeping your knee aligned over your toes.",
        clinician_report: "Patient mock_user_01, week 4, slr. Completed 10/10 reps, max elevation 42 deg (limit 45), extension lag events 1, pain 2/10. Prototype output, not medical advice.",
      },
      log: [
        { kind: "perceive", text: "reps 10/10, angle 42/45, valgus 0, lag 1, over 0, pain 2" },
        { kind: "rules", text: "baseline progress (ok), flex<=45, reps<=10" },
        { kind: "tool", text: "get_history(5) -> 5 sessions" },
        { kind: "tool", text: "get_limits()" },
        { kind: "tool", text: "propose_next_session(progress, flex=45, reps=10, mini_squat)" },
        { kind: "final", text: "progress -> mini_squat, flex<=45, reps=10" },
      ],
    },
  ];

  const nextPlan: NextPlanResponse = {
    source: "agent",
    ts: nowSec - 1 * day,
    exercise: "mini_squat",
    action: "progress",
    max_flexion_deg: 45,
    target_reps: 10,
    question: "Did you feel any stiffness behind the knee after yesterday's SLR set?",
  };

  return { profile, nextPlan, history, decisions };
}

export function loadLocalState(): LocalDemoState {
  if (typeof window === "undefined") return buildDefaultState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const def = buildDefaultState();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(def));
      return def;
    }
    return JSON.parse(raw) as LocalDemoState;
  } catch {
    return buildDefaultState();
  }
}

export function saveLocalState(state: LocalDemoState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors in demo storage
  }
}

export function resetLocalState(): LocalDemoState {
  const def = buildDefaultState();
  saveLocalState(def);
  return def;
}

function localDateIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function computeStreak(history: SessionHistoryItem[]): {
  streakDays: number;
  calendar: StreakDay[];
} {
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const completedDates = new Set(
    history.map((h) => localDateIso(new Date(h.ts * 1000)))
  );

  const calendar: StreakDay[] = [];
  const today = new Date();
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(today);
    d.setDate(today.getDate() - offset);
    const iso = localDateIso(d);
    calendar.push({
      label: dayNames[d.getDay()],
      dateIso: iso,
      completed: completedDates.has(iso),
      isToday: offset === 0,
    });
  }

  let streakDays = 0;
  for (let i = calendar.length - 1; i >= 0; i--) {
    if (calendar[i].completed) {
      streakDays += 1;
    } else if (i === calendar.length - 1) {
      // Today not yet logged doesn't break yesterday's active streak
      continue;
    } else {
      break;
    }
  }
  return { streakDays, calendar };
}

/** Same rule as server next_plan: a cached plan never exceeds the caps of the patient's current week. */
export function boundPlanToWeek(plan: NextPlanResponse, week: number): NextPlanResponse {
  const phase = getPhaseForWeek(week);
  const exercise = EXERCISES[plan.exercise]?.minWeek <= week ? plan.exercise : "mini_squat";
  return { ...plan, exercise, max_flexion_deg: Math.min(plan.max_flexion_deg, phase.max_flexion_deg) };
}

export function getMockDashboard(): DashboardSnapshot {
  const state = loadLocalState();
  const { streakDays, calendar } = computeStreak(state.history);
  return {
    profile: state.profile,
    nextPlan: boundPlanToWeek(state.nextPlan, state.profile.post_op_week),
    history: [...state.history].sort((a, b) => a.ts - b.ts),
    decisions: [...state.decisions].sort((a, b) => b.ts - a.ts),
    streakDays,
    weeklyGoalDays: 5,
    streakCalendar: calendar,
    backendOnline: false,
    mode: "mock",
  };
}

/**
 * Deterministic Safety Guardrail + Planning Agent simulator (mirrors server.py rules & guard).
 * Guarantees pain >= 6 or over_limit >= 3 ALWAYS triggers PAUSE regardless of LLM proposal.
 */
export function runMockAgentAnalysis(payload: SessionReportPayload): AgentAnalysisResponse {
  const state = loadLocalState();
  const ex = normalizeExerciseId(payload.exercise);
  const phase = getPhaseForWeek(payload.week);
  const cap = phase.max_flexion_deg;

  let action: "progress" | "downgrade" | "pause" = "progress";
  let reason = "ok";

  if (payload.pain_score >= 6 || payload.over_limit_events >= 3) {
    action = "pause";
    reason = payload.pain_score >= 6 ? "pain>=6 (safety guardrail)" : "over_limit>=3 (safety guardrail)";
  } else if (
    payload.knee_valgus_events >= 3 ||
    payload.extension_lag_events >= 3 ||
    payload.completed_reps / Math.max(1, payload.target_reps) < 0.7 ||
    payload.pain_score >= 4
  ) {
    action = "downgrade";
    reason =
      payload.extension_lag_events >= 3
        ? "extension_lag>=3"
        : payload.knee_valgus_events >= 3
          ? "knee_valgus>=3"
          : payload.pain_score >= 4
            ? "pain>=4"
            : "completion<70%";
  } else if (
    typeof payload.template_score === "number" &&
    (payload.template_reps ?? 0) > 0 &&
    payload.template_score < 60
  ) {
    // Mirrors server.py decide(): movement drift from recorded reference rep is a soft signal after safety rules.
    action = "downgrade";
    reason = "template_match<60";
  }

  let updatedFlex = Math.min(cap, Math.round(payload.cap_flexion_deg) + 5);
  let updatedReps = Math.min(20, payload.target_reps + 1);
  let nextExercise: ExerciseId = ex;

  if (action === "pause") {
    updatedFlex = Math.min(cap, 30);
    updatedReps = 0;
  } else if (action === "downgrade") {
    updatedFlex = Math.max(20, Math.min(cap, Math.round(payload.cap_flexion_deg) - 10));
    updatedReps = Math.max(4, payload.target_reps - 2);
  } else {
    // Rotate to next unlocked exercise if session was clean
    const nextIdx = (EXERCISE_ORDER.indexOf(ex) + 1) % EXERCISE_ORDER.length;
    const candidate = EXERCISE_ORDER[nextIdx];
    if (EXERCISES[candidate].minWeek <= payload.week) {
      nextExercise = candidate;
    }
  }

  const log: AgentLogEntry[] = [
    {
      kind: "perceive",
      text: `reps ${payload.completed_reps}/${payload.target_reps}, angle ${payload.max_flexion_deg}/${payload.cap_flexion_deg}°, valgus ${payload.knee_valgus_events}, ext_lag ${payload.extension_lag_events}, over ${payload.over_limit_events}, pain ${payload.pain_score}/10`,
    },
  ];
  if (payload.last_answer) {
    log.push({ kind: "memory", text: `patient answered previous follow-up: "${payload.last_answer}"` });
  }
  log.push({
    kind: "rules",
    text: `deterministic baseline -> ${action} (${reason}), flex<=${updatedFlex}°, reps<=${updatedReps}`,
  });
  log.push({ kind: "tool", text: `get_history(5) -> ${state.history.length} sessions` });
  log.push({ kind: "tool", text: "get_limits() -> whitelist & phase caps verified" });

  if (payload.error_keyframes.length > 0) {
    log.push({
      kind: "tool",
      text: `multimodal_review(${payload.error_keyframes.length} error keyframe${payload.error_keyframes.length > 1 ? "s" : ""})`,
    });
  }

  if (action === "pause") {
    log.push({
      kind: "guard",
      text: `VETO progression: Safety Guardrail enforced PAUSE (${reason}); target reps clamped to 0.`,
    });
  } else {
    log.push({
      kind: "tool",
      text: `propose_next_session(${action}, flex=${updatedFlex}, reps=${updatedReps}, ${nextExercise})`,
    });
  }

  log.push({
    kind: "final",
    text: `${action} -> ${nextExercise}, flex<=${updatedFlex}°, reps=${updatedReps}`,
  });

  const coachingByAction = {
    pause:
      "High pain or repeated angle-cap breaches detected. Progression is paused automatically by KinePilot's safety guardrail—please rest, ice if advised, and consult your physiotherapist before resuming.",
    downgrade:
      payload.extension_lag_events > 0
        ? "We noticed knee extension lag during your lift. For the next session we are lowering volume slightly—focus on tightening your quadriceps before lifting the leg."
        : "Your knee alignment or load tolerance slipped slightly today. We have dialed back the next target so you can slow down and keep the knee tracked cleanly over your toes.",
    progress: `Solid controlled session on ${EXERCISES[ex].name}! Your alignment stayed safe within your phase cap. Next session progresses smoothly to ${EXERCISES[nextExercise].name} (${updatedReps} reps, max ${updatedFlex}°).`,
  };

  const question =
    action === "pause"
      ? "Was the pain sharp inside the joint or a dull ache around the incision?"
      : payload.pain_score === 3 || payload.knee_valgus_events === 2 || payload.extension_lag_events === 2
        ? "Did the knee feel unstable or fatiguing during your final 3 reps?"
        : "";

  const clinician_report =
    `Patient ${payload.patient_id}, Week ${payload.week}, ${EXERCISES[ex].name}. ` +
    `Completed ${payload.completed_reps}/${payload.target_reps} reps, peak angle ${payload.max_flexion_deg}° (cap ${payload.cap_flexion_deg}°), ` +
    `valgus ${payload.knee_valgus_events}, extension lag ${payload.extension_lag_events}, over-limit ${payload.over_limit_events}, VAS pain ${payload.pain_score}/10. ` +
    `Decision: ${action.toUpperCase()} (${reason}).` +
    (payload.last_answer ? ` Patient note: "${payload.last_answer}".` : "") +
    " Prototype output, not medical advice.";

  const response: AgentAnalysisResponse = {
    safety_alert: action === "pause",
    next_session_action: action,
    updated_max_flexion: updatedFlex,
    updated_target_reps: updatedReps,
    next_exercise: nextExercise,
    reason,
    coaching_feedback: coachingByAction[action],
    agent_mode: "mock",
    agent_log: log,
    question,
    clinician_report,
    error_keyframes: payload.error_keyframes,
  };

  // Persist into local demo state
  const ts = Math.floor(Date.now() / 1000);
  state.history.push({
    ts,
    week: payload.week,
    exercise: ex,
    reps: payload.completed_reps,
    target: payload.target_reps,
    max_flex: payload.max_flexion_deg,
    cap_flex: payload.cap_flexion_deg,
    valgus: payload.knee_valgus_events,
    extension_lag: payload.extension_lag_events,
    pain: payload.pain_score,
    action,
  });
  state.decisions.unshift({
    ts,
    mode: "mock",
    rules: { next_session_action: action, updated_max_flexion: updatedFlex, updated_target_reps: updatedReps, reason },
    proposal: { action, max_flexion_deg: updatedFlex, target_reps: updatedReps, exercise: nextExercise, reason },
    final: {
      next_session_action: action,
      updated_max_flexion: updatedFlex,
      updated_target_reps: updatedReps,
      next_exercise: nextExercise,
      question,
      coaching_feedback: response.coaching_feedback,
      clinician_report,
    },
    log,
  });
  state.nextPlan = {
    source: "agent",
    ts,
    exercise: nextExercise,
    action,
    max_flexion_deg: updatedFlex,
    target_reps: updatedReps,
    question,
  };
  saveLocalState(state);

  return response;
}

/** Simulated PDF onboarding parser (used when Member B's /api/onboarding is offline/not ready yet). */
export function runMockOnboarding(fileName: string, weekOverride?: number): PatientProfile {
  const lower = fileName.toLowerCase();
  const weekMatch = lower.match(/week[\s_-]?(\d+)/i);
  const week = weekOverride ?? (weekMatch ? Math.min(12, Math.max(0, parseInt(weekMatch[1], 10))) : 4);
  const phase = getPhaseForWeek(week);
  const side: "L" | "R" = lower.includes("right") ? "R" : "L";

  const state = loadLocalState();
  const profile: PatientProfile = {
    patient_id: "mock_user_01",
    patient_name: lower.includes("jordan")
      ? "Jordan Lim (Simulated)"
      : lower.includes("maya")
        ? "Maya Chen (Simulated)"
        : "Alex Tan (Simulated)",
    post_op_week: week,
    graft_type: lower.includes("patellar") ? "BTB Patellar Tendon Autograft" : "Hamstring Autograft (ACL-R)",
    surgical_side: side,
    max_flexion_deg: phase.max_flexion_deg,
    max_slr_deg: phase.max_slr_deg,
    contraindications: [
      `Knee flexion strictly capped at ${phase.max_flexion_deg}° for Post-Op Week ${week}`,
      "Avoid medial knee collapse (valgus) during closed-chain mini squats",
      "Mandatory guardrail pause if VAS pain >= 6/10 or repeated cap breaches",
    ],
    clinician_notes: `Parsed from simulated discharge record "${fileName}". ${phase.phase_label}. Demo use only — not medical advice.`,
    weekly_plan: [
      {
        exercise: "slr",
        target_reps: phase.default_reps,
        max_angle_deg: phase.max_slr_deg,
        sets: 2,
        frequency: "Daily",
        focus: "Zero extension lag (< 15° knee bend)",
      },
      {
        exercise: "mini_squat",
        target_reps: phase.default_reps,
        max_angle_deg: phase.max_flexion_deg,
        sets: 2,
        frequency: "5x / week",
        focus: "Frontal-plane valgus guard",
      },
      ...(week >= 2
        ? [
            {
              exercise: "seated_flexion" as ExerciseId,
              target_reps: phase.default_reps,
              max_angle_deg: phase.max_flexion_deg,
              sets: 2,
              frequency: "Daily",
              focus: `Controlled flexion toward ${phase.max_flexion_deg}° cap`,
            },
          ]
        : []),
    ],
    source_document: fileName,
  };

  state.profile = profile;
  state.nextPlan = {
    source: "onboarding",
    ts: Math.floor(Date.now() / 1000),
    exercise: week < 2 ? "slr" : "mini_squat",
    action: "start",
    max_flexion_deg: phase.max_flexion_deg,
    target_reps: phase.default_reps,
    question: "",
  };
  saveLocalState(state);
  return profile;
}

export function runMockNudge(channel: "telegram" | "email"): NudgeDemoResponse {
  const state = loadLocalState();
  const { streakDays } = computeStreak(state.history);
  return {
    ok: true,
    channel: "mock_preview",
    recipient: channel === "telegram" ? "@kinepilot_demo_patient (Telegram Bot)" : "demo.patient@kinepilot.local (SMTP)",
    message: `Hi ${state.profile.patient_name.split(" ")[0]}! Your ${streakDays}-day ACL rehab streak is at risk. A gentle 5-minute ${EXERCISES[state.nextPlan.exercise].name} session (capped at ${state.nextPlan.max_flexion_deg}°) keeps your knee recovery on track!`,
    sent_at: new Date().toISOString(),
  };
}
