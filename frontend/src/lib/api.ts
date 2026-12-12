import { getPhaseForWeek, normalizeExerciseId, toLegacyExerciseId } from "./exercises";
import {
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

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 4500): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBackendHealth(): Promise<boolean> {
  if (getApiModePreference() === "mock") return false;
  try {
    await fetchJson("/api/exercises", undefined, 2000);
    return true;
  } catch {
    return false;
  }
}

export async function fetchNextPlan(patientId = "mock_user_01", week = 4): Promise<NextPlanResponse> {
  if (getApiModePreference() === "mock") {
    const state = loadLocalState();
    const p = getPhaseForWeek(week);
    return {
      ...state.nextPlan,
      max_flexion_deg: Math.min(state.nextPlan.max_flexion_deg, p.max_flexion_deg),
    };
  }
  try {
    const raw = await fetchJson<NextPlanResponse & { exercise: string }>(
      `/api/next?patient_id=${encodeURIComponent(patientId)}&week=${week}`
    );
    return {
      ...raw,
      exercise: normalizeExerciseId(raw.exercise),
    };
  } catch {
    const state = loadLocalState();
    const p = getPhaseForWeek(week);
    return {
      ...state.nextPlan,
      max_flexion_deg: Math.min(state.nextPlan.max_flexion_deg, p.max_flexion_deg),
    };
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
      3000
    );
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

  const send = async (body: SessionReportPayload) => {
    const res = await fetch("/api/agent/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res;
  };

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

    const res = await fetch("/api/onboarding", {
      method: "POST",
      body: formData,
    });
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
      5000
    );
  } catch {
    return runMockNudge(channel);
  }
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
    const raw = await fetchJson<ReferenceTemplate>(`/api/reference?exercise=${encodeURIComponent(exercise)}`, undefined, 3000);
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
