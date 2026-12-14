"""Offline/online parity: the browser's mock agent (used when the backend is down) must make the same safety
decision as server.py on every case of a grid. Run: python parity.py  (needs node + frontend deps)
"""
import json
import os
import subprocess
import sys

os.environ.pop("GEMINI_API_KEY", None)
ROOT = os.path.dirname(os.path.abspath(__file__))
FE = os.path.join(ROOT, "frontend")
sys.path.insert(0, ROOT)
import server  # noqa: E402

npx = "npx.cmd" if os.name == "nt" else "npx"
subprocess.run([npx, "tsc", "src/lib/mockEngine.ts", "--outDir", ".fsm-test", "--module", "commonjs", "--target",
                "es2020", "--skipLibCheck", "--esModuleInterop"], cwd=FE, check=True)
cases = json.loads(subprocess.run(["node", "scripts/mock_parity.cjs"], cwd=FE, check=True,
                                  capture_output=True, text=True).stdout)
bad = []
for c in cases:
    r = server.Report(**c["p"])
    want = server.decide(r)
    pcap = server.phase(r.week)["max_flexion_deg"]
    got = (c["action"], c["flex"], c["reps"], c["alert"])
    exp = (want["next_session_action"], want["updated_max_flexion"], want["updated_target_reps"], want["safety_alert"])
    if got != exp or c["flex"] > pcap or server.EXERCISES[c["ex"]]["min_week"] > r.week:
        bad.append(f"{c['p']['week']=} pain={c['p']['pain_score']} over={c['p']['over_limit_events']} "
                   f"valgus={c['p']['knee_valgus_events']} lag={c['p']['extension_lag_events']} "
                   f"done={c['p']['completed_reps']} cap={c['p']['cap_flexion_deg']}: browser {got} vs server {exp}")
print(f"parity: {len(cases)} cases")
print("\n".join("FAIL " + b for b in bad[:15]) or "PARITY OK")
sys.exit(1 if bad else 0)
