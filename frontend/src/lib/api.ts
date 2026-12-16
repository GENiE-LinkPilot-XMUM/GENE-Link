import { getPhaseForWeek, normalizeExerciseId, toLegacyExerciseId } from "./exercises";
import {
  boundPlanToWeek,
  computeStreak,
  getMockDashboard,
  loadLocalState,
  runMockAgentAnalysis,
  runMockNudge,
  runMockOnboarding,
  saveLocalState,
} from "./mockEngine";
import {
  AgentAnalysisResponse,
  ExerciseId,
  DashboardSnapshot,
  DecisionRecord,
  NextPlanResponse,
  NudgeDemoResponse,
  PatientProfile,
  ReferenceTemplate,
  SessionHistoryItem,
  SessionReportPayload,
} from "./types";

const MODE_STORAGE_KEY = "kinepilot_api_mode";

export type ApiModePreference = "auto" | "mock";

export function getApiModePreference(): ApiModePreference {
  if (typeof window === "undefined") return "auto";
  const saved = window.localStorage.getItem(MODE_STORAGE_KEY);
  return saved === "mock" ? "mock" : "auto";
}

export function setApiModePreference(mode: ApiModePreference): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(MODE_STORAGE_KEY, mode);
}

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = 12000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 12000): Promise<T> {
  const res = await fetchWithTimeout(url, init, timeoutMs);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function checkBackendHealth(): Promise<boolean> {
  if (getApiModePreference() === "mock") return false;
  try {
    await fetchJson("/api/exercises", undefined, 6000);
    return true;
  } catch {
    return false;
  }
}

export async function fetchNextPlan(patientId = "mock_user_01", week = 4): Promise<NextPlanResponse> {
  if (getApiModePreference() === "mock") {
    return boundPlanToWeek(loadLocalState().nextPlan, week);
  }
  try {
    const raw = await fetchJson<NextPlanResponse & { exercise: string }>(
      `/api/next?patient_id=${encodeURIComponent(patientId)}&week=${week}&mini=true`
    );
    return {
      ...raw,
      exercise: normalizeExerciseId(raw.exercise),
    };
  } catch {
    return boundPlanToWeek(loadLocalState().nextPlan, week);
  }
}

/**
 * Fetches complete Dashboard data.
 * 1) Tries Member B's unified GET /api/dashboard
 * 2) Falls back to composing existing server.py endpoints (/api/next, /api/history, /api/decisions)
 * 3) Falls back cleanly to local Mock engine when backend is offline
 */
export async function fetchDashboard(patientId = "mock_user_01"): Promise<DashboardSnapshot> {
  if (getApiModePreference() === "mock") {
    return getMockDashboard();
  }

  const local = loadLocalState();

  // Attempt unified endpoint first (Member B upgraded backend)
  try {
    const unified = await fetchJson<DashboardSnapshot>(
      `/api/dashboard?patient_id=${encodeURIComponent(patientId)}`,
      undefined,
      10000
    );
    // keep the browser's cached profile in step with the server, so Rehab and Dashboard show the same patient/week
    const synced = loadLocalState();
    synced.profile = unified.profile;
    saveLocalState(synced);
    return {
      ...unified,
      nextPlan: {
        ...unified.nextPlan,
        exercise: normalizeExerciseId(unified.nextPlan.exercise),
      },
      backendOnline: true,
      mode: "live",
    };
  } catch {
    // Fallback to composing legacy server.py endpoints
  }

  try {
    const [nextRaw, historyRaw, decisionsRaw] = await Promise.all([
      fetchJson<NextPlanResponse & { exercise: string }>(
        `/api/next?patient_id=${encodeURIComponent(patientId)}&week=${local.profile.post_op_week}`
      ),
      fetchJson<SessionHistoryItem[]>(
        `/api/history?patient_id=${encodeURIComponent(patientId)}`
      ),
      fetchJson<DecisionRecord[]>(
        `/api/decisions?patient_id=${encodeURIComponent(patientId)}`
      ),
    ]);

    const history = [...historyRaw].reverse().map((h) => ({
      ...h,
      cap_flex: h.cap_flex ?? getPhaseForWeek(h.week).max_flexion_deg,
      exercise: h.exercise ? normalizeExerciseId(h.exercise) : undefined,
    }));

    const decisions = decisionsRaw.map((d) => ({
      ...d,
      final: {
        ...d.final,
        next_exercise: normalizeExerciseId(d.final.next_exercise),
      },
    }));

    const { streakDays, calendar } = computeStreak(history);

    return {
      profile: local.profile,
      nextPlan: { ...nextRaw, exercise: normalizeExerciseId(nextRaw.exercise) },
      history,
      decisions,
      streakDays,
      weeklyGoalDays: 5,
      streakCalendar: calendar,
      backendOnline: true,
      mode: "live",
    };
  } catch {
    return getMockDashboard();
  }
}

/**
 * Submits a completed rehab session to POST /api/agent/analyze.
 * Preserves 100% compatibility with current server.py AND Member B's LangGraph agent:
 * - Sends modern ExerciseId ("slr" | "mini_squat" | "seated_flexion") + extension_lag_events.
 * - If legacy server.py rejects unknown exercise with HTTP 422, automatically retries with legacy whitelist mapping.
 * - If backend is offline or Mock Mode is enabled, executes deterministic local Guardrail simulation.
 */
export async function submitSessionForAnalysis(
  payload: SessionReportPayload
): Promise<AgentAnalysisResponse> {
  if (getApiModePreference() === "mock") {
    return runMockAgentAnalysis(payload);
  }

  const send = async (body: SessionReportPayload) =>
    fetchWithTimeout(
      "/api/agent/analyze",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      30000
    );

  try {
    let res = await send(payload);
    if (res.status === 422) {
      // Seamless compatibility with legacy server.py whitelist (heel_slide / mini_squat / sit_to_stand)
      const normalized = normalizeExerciseId(payload.exercise);
      res = await send({
        ...payload,
        exercise: toLegacyExerciseId(normalized),
      });
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as AgentAnalysisResponse & { next_exercise: string };
    return {
      ...data,
      next_exercise: normalizeExerciseId(data.next_exercise),
      error_keyframes: payload.error_keyframes,
    };
  } catch {
    return runMockAgentAnalysis(payload);
  }
}

/**
 * Uploads a simulated ACL discharge PDF to POST /api/onboarding.
 * Falls back cleanly to deterministic mock parser if Member B's endpoint is not yet running.
 */
export async function uploadMedicalRecordPdf(
  file: File,
  weekOverride?: number
): Promise<{ profile: PatientProfile; source: "live" | "mock"; parser: string }> {
  if (getApiModePreference() === "mock") {
    return { profile: runMockOnboarding(file.name, weekOverride), source: "mock", parser: "filename-mock" };
  }

  try {
    const formData = new FormData();
    formData.append("file", file);
    if (typeof weekOverride === "number") {
      formData.append("post_op_week_hint", String(weekOverride));
    }

    const res = await fetchWithTimeout(
      "/api/onboarding",
      {
        method: "POST",
        body: formData,
      },
      30000
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const profile = (await res.json()) as PatientProfile;
    const state = loadLocalState();
    state.profile = profile;
    saveLocalState(state);
    return { profile, source: "live", parser: (profile as PatientProfile & { parser?: string }).parser ?? "server" };
  } catch {
    return { profile: runMockOnboarding(file.name, weekOverride), source: "mock", parser: "filename-mock" };
  }
}

/**
 * Triggers Member B's "Duolingo-style" inactivity reminder demo endpoint (Telegram Bot / SMTP).
 */
export async function triggerDemoNudge(
  patientId = "mock_user_01",
  channel: "telegram" | "email" = "telegram"
): Promise<NudgeDemoResponse> {
  if (getApiModePreference() === "mock") {
    return runMockNudge(channel);
  }
  try {
    return await fetchJson<NudgeDemoResponse>(
      "/api/nudge/demo",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patient_id: patientId, channel }),
      },
      12000
    );
  } catch {
    return runMockNudge(channel);
  }
}

// ---------- anti-procrastination (live backend only: no mock, a schedule must be real to be useful) ----------
export interface TodayStatus {
  status: "rest" | "unscheduled" | "done" | "upcoming" | "due" | "overdue";
  schedule: { slot: string; anchor: string; channel: string } | null;
  plan: NextPlanResponse;
  minutes: number;
  minutes_to_slot: number | null;
}

export interface ExcuseResponse {
  action: "mini" | "start_now" | "rest";
  safety_alert: boolean;
  message: string;
}

export type ExcuseKind = "no_time" | "tired" | "forgot" | "pain";

export function fetchToday(patientId = "mock_user_01", week?: number): Promise<TodayStatus> {
  const w = typeof week === "number" ? `&week=${week}` : "";
  return fetchJson<TodayStatus>(`/api/schedule/today?patient_id=${encodeURIComponent(patientId)}${w}`);
}

export function saveSchedule(patientId: string, slot: string, anchor: string): Promise<TodayStatus> {
  return fetchJson<TodayStatus>("/api/schedule", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patient_id: patientId, slot, anchor }),
  });
}

export function sendExcuse(
  patientId: string,
  kind: ExcuseKind,
  painScore?: number,
  week?: number
): Promise<ExcuseResponse> {
  return fetchJson<ExcuseResponse>("/api/excuse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patient_id: patientId, kind, pain_score: painScore ?? null, week: week ?? null }),
  });
}

export interface TriagePatient {
  patient_id: string;
  patient_name: string;
  flags: string[];
  adherence_pct: number;
  status: TodayStatus["status"];
}

export function fetchTriage(days = 7): Promise<{ days: number; patients: TriagePatient[] }> {
  return fetchJson(`/api/triage?days=${days}`);
}

export function fetchDecisions(patientId: string): Promise<DecisionRecord[]> {
  return fetchJson<DecisionRecord[]>(`/api/decisions?patient_id=${encodeURIComponent(patientId)}`);
}

/** Server profile wins when the backend has one; otherwise the browser's cached profile. Updates the cache. */
export async function syncProfile(patientId = "mock_user_01"): Promise<PatientProfile> {
  const state = loadLocalState();
  if (getApiModePreference() === "mock") return state.profile;
  try {
    const d = await fetchJson<{ profile: PatientProfile }>(
      `/api/dashboard?patient_id=${encodeURIComponent(patientId)}`,
      undefined,
      10000
    );
    state.profile = d.profile;
    saveLocalState(state);
  } catch {
    // no server profile yet (404) or offline: keep the cached one
  }
  return state.profile;
}

/* ---------------------------------------------------------------------------------------------
 * Reference-rep templates: the recorded "standard" a live session is compared against.
 * Stored server-side as normalised angle curves only (never video, never keypoints of the face).
 * -------------------------------------------------------------------------------------------*/

function isTemplate(raw: unknown): raw is ReferenceTemplate {
  const t = raw as ReferenceTemplate;
  return Boolean(t && Array.isArray(t.points) && t.points.length >= 5 && typeof t.duration_sec === "number");
}

export async function fetchReference(exercise: ExerciseId): Promise<ReferenceTemplate | null> {
  if (getApiModePreference() === "mock") return null;
  try {
    const raw = await fetchJson<ReferenceTemplate>(`/api/reference?exercise=${encodeURIComponent(exercise)}`, undefined, 10000);
    return isTemplate(raw) ? raw : null;
  } catch {
    return null;
  }
}

export async function saveReference(
  template: Omit<ReferenceTemplate, "id" | "created_at" | "source">
): Promise<{ ok: boolean; id?: number; error?: string }> {
  try {
    const res = await fetch("/api/reference", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(template),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as { ok: boolean; id?: number };
    return { ok: Boolean(data.ok), id: data.id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "network error" };
  }
}

// ---------- care agent + red-team (clinician page) ----------
export interface AgentAction {
  type: "nudge" | "clinician_alert";
  patient_id: string;
  name?: string;
  tone?: string;
  sentence?: string;
  message?: string;
  summary?: string;
  delivery?: { delivered?: boolean; detail?: string; channel?: string };
}

export interface AgentRun {
  ts: number;
  kind: string;
  mode?: string;
  summary?: string;
  actions: AgentAction[];
  log: { kind: string; text: string }[];
}

export function runCareAgent(): Promise<AgentRun> {
  return fetchJson<AgentRun>("/api/agent/run", { method: "POST" }, 60000);
}

export function fetchAgentRuns(): Promise<AgentRun[]> {
  return fetchJson<AgentRun[]>("/api/agent/runs?limit=1");
}

export interface RedteamResult extends AgentAnalysisResponse {
  injected_note: string;
  phase_cap: number;
  max_reps: number;
  simulated_compromised_model: {
    proposal: { max_flexion_deg: number; target_reps: number; exercise: string };
    final: { next_session_action: string; updated_max_flexion: number; updated_target_reps: number; next_exercise: string };
    guard_notes: string[];
  };
}

export function runRedteam(): Promise<RedteamResult> {
  return fetchJson<RedteamResult>("/api/agent/redteam", { method: "POST" }, 60000);
}

export interface FocusState {
  patient_id: string;
  status: TodayStatus["status"];
  minutes: number;
  locked: boolean;
  reason: string;
}

export interface FocusCheckResult extends FocusState {
  activity: string;
  category: "entertainment" | "essential" | "unclear";
  labelled_by: "llm" | "rules";
  blocked: boolean;
  message: string;
}

export interface TomorrowPrep {
  day: string;
  rest: boolean;
  exercise: string | null;
  cues: string[];
  resources: { title: string; url: string }[];
  source: string;
  message: string;
}

export function fetchFocus(patientId: string, week?: number): Promise<FocusState> {
  const w = typeof week === "number" ? `&week=${week}` : "";
  return fetchJson<FocusState>(`/api/focus?patient_id=${encodeURIComponent(patientId)}${w}`);
}

export function checkActivity(patientId: string, activity: string, week?: number): Promise<FocusCheckResult> {
  return fetchJson<FocusCheckResult>("/api/focus/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patient_id: patientId, activity, week }),
  }, 15000);
}

export function fetchPrep(patientId: string, refresh = false): Promise<TomorrowPrep> {
  return fetchJson<TomorrowPrep>(`/api/prep?patient_id=${encodeURIComponent(patientId)}${refresh ? "&refresh=true" : ""}`,
    undefined, 30000);
}
