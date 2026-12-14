// Dump the offline (browser) agent's decisions over a grid, for parity checking against server.py.
// Run via: python parity.py   (compiles mockEngine.ts first)
const { runMockAgentAnalysis } = require("../.fsm-test/mockEngine.js");
const out = [];
for (const week of [0, 2, 3, 4, 6, 8, 9, 20])
  for (const pain of [0, 3, 4, 5, 6, 9])
    for (const over of [0, 2, 3])
      for (const valgus of [0, 3])
        for (const lag of [0, 3])
          for (const done of [5, 10])
            for (const cap of [30, 45, 90]) {
              const p = { patient_id: "parity", exercise: "mini_squat", week, target_reps: 10, completed_reps: done,
                max_flexion_deg: 30, cap_flexion_deg: cap, over_limit_events: over, knee_valgus_events: valgus,
                extension_lag_events: lag, avg_hold_sec: 1, pain_score: pain, error_keyframes: [], last_answer: "" };
              const r = runMockAgentAnalysis(p);
              out.push({ p, action: r.next_session_action, flex: r.updated_max_flexion, reps: r.updated_target_reps,
                ex: r.next_exercise, alert: r.safety_alert });
            }
process.stdout.write(JSON.stringify(out));
