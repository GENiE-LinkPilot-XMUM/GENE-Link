import { ExerciseId, ExerciseSpec, LegacyExerciseId, PhaseLimit } from "./types";

/** General references (same as server.py GUIDELINES). Numeric caps here are demo values, not taken from them. */
const GUIDELINES =
  "Wright RW et al. MOON Guidelines, Sports Health 2015;7(3):239-243; Melbourne ACL Rehabilitation Guide 2.0 (2018); van Melick N et al. Br J Sports Med 2016;50:1506-1515";

/**
 * Deterministic post-op ACL rehabilitation phase limits.
 * Mirrors server.py PHASES table for frontend guard preview and offline demo parity.
 * NOTE: Prototype mock clinical values; Member C to align final citations with guidelines.
 */
export const PHASES: PhaseLimit[] = [
  { max_week: 2, max_flexion_deg: 30, max_slr_deg: 35, default_reps: 8, phase_label: "Phase 1 · Early Protection (Weeks 0–2)" },
  { max_week: 4, max_flexion_deg: 45, max_slr_deg: 45, default_reps: 10, phase_label: "Phase 2 · Controlled ROM (Weeks 3–4)" },
  { max_week: 6, max_flexion_deg: 60, max_slr_deg: 55, default_reps: 10, phase_label: "Phase 3 · Neuromuscular Control (Weeks 5–6)" },
  { max_week: 8, max_flexion_deg: 75, max_slr_deg: 60, default_reps: 12, phase_label: "Phase 4 · Progressive Loading (Weeks 7–8)" },
  { max_week: 52, max_flexion_deg: 90, max_slr_deg: 70, default_reps: 12, phase_label: "Phase 5 · Functional Strength (Week 9+)" },
];

export const EXERCISES: Record<ExerciseId, ExerciseSpec> = {
  slr: {
    id: "slr",
    legacyId: "heel_slide",
    name: "Straight Leg Raise (SLR)",
    shortName: "SLR",
    minWeek: 0,
    recommendedView: "side",
    muscles: ["quadriceps", "hip flexors"],
    primaryMetricLabel: "Hip Elevation",
    secondaryMetricLabel: "Knee Lag",
    targetDescription: "Lie supine, lock the knee straight (< 15° flex), raise leg to 30°–45°, hold briefly, lower with control.",
    safetyNote: "Trigger Extension Lag alert & keyframe capture if knee bends > 15° while leg is elevated.",
    presetVideoPath: "/demo-videos/slr_demo.mp4",
    presetVideoLabel: "Preset: SLR (with extension lag demo)",
    source: GUIDELINES,
  },
  mini_squat: {
    id: "mini_squat",
    legacyId: "mini_squat",
    name: "Mini Squat (Valgus Guard)",
    shortName: "Mini Squat",
    minWeek: 0,
    recommendedView: "front",
    muscles: ["quadriceps", "gluteus maximus", "hamstrings"],
    primaryMetricLabel: "Knee Flexion",
    secondaryMetricLabel: "Valgus Ratio",
    targetDescription: "Stand hip-width apart, squat within your phase flexion cap while keeping knees tracked over toes.",
    safetyNote: "Trigger Knee Valgus alert & keyframe capture if medial knee collapse exceeds 0.07 leg-length ratio.",
    presetVideoPath: "/demo-videos/mini_squat_valgus.mp4",
    presetVideoLabel: "Preset: Mini Squat (with knee valgus demo)",
    source: GUIDELINES,
  },
  seated_flexion: {
    id: "seated_flexion",
    legacyId: "sit_to_stand",
    name: "Seated Knee Flexion",
    shortName: "Seated Flexion",
    minWeek: 2,
    recommendedView: "side",
    muscles: ["hamstrings", "quadriceps"],
    primaryMetricLabel: "Knee Flexion",
    secondaryMetricLabel: "ROM Cap",
    targetDescription: "Sit tall on a chair, bend the surgical knee smoothly toward your ROM target without exceeding the cap.",
    safetyNote: "Trigger Over-Limit alert & keyframe capture immediately if knee flexion exceeds phase limit.",
    presetVideoPath: "/demo-videos/seated_flexion.mp4",
    presetVideoLabel: "Preset: Seated Flexion (ROM progression demo)",
    source: GUIDELINES,
  },
};

export const EXERCISE_ORDER: ExerciseId[] = ["slr", "mini_squat", "seated_flexion"];

export function getPhaseForWeek(week: number): PhaseLimit {
  const clamped = Math.max(0, Math.min(52, Math.round(week)));
  for (const p of PHASES) {
    if (clamped <= p.max_week) return p;
  }
  return PHASES[PHASES.length - 1];
}

/** Normalize both new and legacy exercise IDs coming from server.py or LangGraph backend. */
export function normalizeExerciseId(raw: string | undefined | null): ExerciseId {
  if (raw === "slr" || raw === "mini_squat" || raw === "seated_flexion") {
    return raw;
  }
  if (raw === "heel_slide") return "slr";
  if (raw === "sit_to_stand") return "seated_flexion";
  return "mini_squat";
}

/** Map new IDs back to legacy server.py whitelist when talking to un-updated backend. */
export function toLegacyExerciseId(id: ExerciseId): LegacyExerciseId {
  return EXERCISES[id].legacyId;
}
