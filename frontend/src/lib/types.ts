export type ExerciseId = "slr" | "mini_squat" | "seated_flexion";
export type LegacyExerciseId = "heel_slide" | "mini_squat" | "sit_to_stand";
export type CameraView = "side" | "front";
export type TargetSide = "auto" | "L" | "R";
export type SessionAction = "progress" | "downgrade" | "pause" | "start";

export interface PhaseLimit {
  max_week: number;
  max_flexion_deg: number;
  max_slr_deg: number;
  default_reps: number;
  phase_label: string;
}

export interface ExerciseSpec {
  id: ExerciseId;
  legacyId: LegacyExerciseId;
  name: string;
  shortName: string;
  minWeek: number;
  recommendedView: CameraView;
  muscles: string[];
  primaryMetricLabel: string;
  secondaryMetricLabel: string;
  targetDescription: string;
  safetyNote: string;
  presetVideoPath: string;
  presetVideoLabel: string;
  source: string;
}

export interface PatientProfile {
  patient_id: string;
  patient_name: string;
  post_op_week: number;
  graft_type: string;
  surgical_side: "L" | "R";
  max_flexion_deg: number;
  max_slr_deg: number;
  contraindications: string[];
  clinician_notes: string;
  weekly_plan: WeeklyPlanItem[];
  source_document?: string;
  /** Which extraction layer produced this plan: llm -> regex -> week hint. */
  parser?: "llm" | "regex" | "hint";
}

export interface WeeklyPlanItem {
  exercise: ExerciseId;
  target_reps: number;
  max_angle_deg: number;
  sets: number;
  frequency: string;
  focus: string;
}

export interface NextPlanResponse {
  source: "agent" | "default" | "onboarding";
  ts?: number;
  exercise: ExerciseId;
  action: SessionAction;
  max_flexion_deg: number;
  target_reps: number;
  question: string;
  mini?: boolean; // excuse today: 1 short set instead of the full plan
}

export interface ErrorKeyframe {
  dataUrl: string;
  reason: "knee_valgus" | "extension_lag" | "over_limit";
  angleDeg: number;
  timestampMs: number;
}

export interface SessionReportPayload {
  patient_id: string;
  exercise: ExerciseId | LegacyExerciseId;
  week: number;
  target_reps: number;
  completed_reps: number;
  max_flexion_deg: number;
  cap_flexion_deg: number;
  over_limit_events: number;
  knee_valgus_events: number;
  extension_lag_events: number;
  avg_hold_sec: number;
  pain_score: number;
  error_keyframes: string[];
  last_answer: string;
  /** Reference-template flow score, filled by the frontend when a reference rep exists. */
  template_score?: number;
  template_worst_phase_pct?: number;
  template_delta_deg?: number;
  template_reps?: number;
}

/** A single point of a rep, phase normalised to 0..1 and angle in degrees. */
export interface RepTracePoint {
  phase: number;
  angle: number;
}

/** One completed rep captured from the live loop, ready for template scoring. */
export interface RepCapture {
  index: number;
  durationSec: number;
  peak: number;
  trace: RepTracePoint[];
}

/** The recorded "standard" a session is compared against. */
export interface ReferenceTemplate {
  source?: "reference" | "none";
  id?: number;
  created_at?: number;
  exercise: ExerciseId;
  view: CameraView;
  label: string;
  points: Array<[number, number]>;
  peak: number;
  duration_sec: number;
}

/** Result of comparing one rep against the reference template. */
export interface TemplateMatch {
  score: number;
  maeDeg: number;
  /** Signed amplitude difference at the peak of the movement, in degrees. */
  peakGapDeg: number;
  worstPhasePct: number;
  worstDeltaDeg: number;
  durationRatio: number;
}

export interface AgentLogEntry {
  kind: "perceive" | "memory" | "rules" | "tool" | "guard" | "final" | "agent";
  text: string;
}

export interface AgentAnalysisResponse {
  safety_alert: boolean;
  next_session_action: "progress" | "downgrade" | "pause";
  updated_max_flexion: number;
  updated_target_reps: number;
  next_exercise: ExerciseId;
  reason: string;
  coaching_feedback: string;
  agent_mode: "llm" | "rules" | "mock";
  agent_log: AgentLogEntry[];
  question: string;
  clinician_report: string;
  error_keyframes?: string[];
}

export interface SessionHistoryItem {
  ts: number;
  week: number;
  exercise?: ExerciseId;
  reps: number;
  target: number;
  max_flex: number;
  cap_flex?: number;
  valgus: number;
  extension_lag?: number;
  pain: number;
  action: string;
}

export interface DecisionRecord {
  ts: number;
  mode: string;
  rules: Record<string, unknown>;
  proposal: Record<string, unknown>;
  final: {
    next_session_action: "progress" | "downgrade" | "pause";
    updated_max_flexion: number;
    updated_target_reps: number;
    next_exercise: ExerciseId;
    question?: string;
    coaching_feedback?: string;
    clinician_report?: string;
  };
  log: AgentLogEntry[];
}

export interface StreakDay {
  label: string;
  dateIso: string;
  completed: boolean;
  isToday: boolean;
}

export interface DashboardSnapshot {
  profile: PatientProfile;
  nextPlan: NextPlanResponse;
  history: SessionHistoryItem[];
  decisions: DecisionRecord[];
  streakDays: number;
  weeklyGoalDays: number;
  streakCalendar: StreakDay[];
  totalSessions?: number; // all sessions; history holds only the last 10
  backendOnline: boolean;
  mode: "live" | "mock";
}

export interface NudgeDemoResponse {
  ok: boolean;
  channel: "telegram" | "email" | "mock_preview";
  recipient: string;
  message: string;
  sent_at: string;
  delivered?: boolean;
  detail?: string;
}
