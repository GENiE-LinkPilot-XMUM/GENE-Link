"""Guardrail + agent + onboarding + template + nudge regression tests.

Run: python tests.py     (exits non-zero on failure)
"""
import logging
import os
import pathlib
import sys
import tempfile

os.environ.pop("GEMINI_API_KEY", None)  # force the deterministic rule path
os.environ.pop("TELEGRAM_BOT_TOKEN", None)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

logging.getLogger("pypdf").setLevel(logging.ERROR)  # the corrupt-PDF test is expected to fail extraction
import server  # noqa: E402
import make_mock_pdf  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

server.DB = pathlib.Path(tempfile.mkdtemp()) / "t.db"
server.SAMPLES = pathlib.Path(tempfile.mkdtemp()) / "data" / "samples.jsonl"
c = TestClient(server.app)

base = dict(patient_id="t", week=4, target_reps=10, completed_reps=10, max_flexion_deg=40, cap_flexion_deg=45,
            over_limit_events=0, knee_valgus_events=0, extension_lag_events=0, avg_hold_sec=2, pain_score=0)


def post(**kw):
    r = c.post("/api/agent/analyze", json={**base, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def err(**kw):
    return c.post("/api/agent/analyze", json={**base, **kw}).status_code


# ---------------------------------------------------------------- rule baselines
assert post()["next_session_action"] == "progress"
assert post(pain_score=6)["next_session_action"] == "pause" and post(pain_score=6)["updated_target_reps"] == 0
assert post(knee_valgus_events=3)["next_session_action"] == "downgrade"
assert err(exercise="deadlift") == 422 and err(pain_score=11) == 422

# ---------------------------------------------------------------- extension lag now drives the decision
d = post(extension_lag_events=3)
assert d["next_session_action"] == "downgrade" and d["reason"] == "extension_lag>=3", d
assert "extension-lag 3" in d["clinician_report"], d["clinician_report"]
assert post(extension_lag_events=2)["next_session_action"] == "progress"

# ---------------------------------------------------------------- reference-template score (soft signal)
assert post(template_score=50, template_reps=4)["next_session_action"] == "downgrade"
assert post(template_score=50, template_reps=4)["reason"] == "template_match<60"
assert post(template_score=88, template_reps=4)["next_session_action"] == "progress"
assert post(template_score=10, template_reps=4, pain_score=6)["next_session_action"] == "pause"  # safety wins
assert post(template_score=10, template_reps=0)["next_session_action"] == "progress"  # no reference -> ignored

# ---------------------------------------------------------------- guard: LLM can never be riskier than rules
r = server.Report(**{**base, "pain_score": 6})
rules = server.decide(r)
f, n = server.guard(r, rules, dict(action="progress", max_flexion_deg=90, target_reps=20, exercise="seated_flexion"))
assert f["next_session_action"] == "pause" and f["updated_target_reps"] == 0 and f["next_exercise"] == "mini_squat"
assert any("VETO" in x for x in n), (f, n)

r = server.Report(**base)
rules = server.decide(r)
f, n = server.guard(r, rules, dict(action="progress", max_flexion_deg=90, target_reps=20, exercise="mini_squat"))
assert f["updated_max_flexion"] == rules["updated_max_flexion"]
assert f["updated_target_reps"] == rules["updated_target_reps"] and any("CLAMP" in x for x in n)

f, n = server.guard(r, rules, dict(action="downgrade", max_flexion_deg=30, target_reps=6, exercise="seated_flexion", reason="x"))
assert f["next_session_action"] == "downgrade" and f["updated_max_flexion"] == 30 and f["updated_target_reps"] == 6

r2 = server.Report(**{**base, "week": 1})
f, n = server.guard(r2, server.decide(r2), dict(exercise="seated_flexion"))
assert f["next_exercise"] == "mini_squat" and any("VETO exercise" in x for x in n)

f, n = server.guard(r, rules, {"action": "banana"})
assert f["next_session_action"] == "progress"

# legacy exercise ids are accepted and normalised (no more 422 round-trip from the frontend)
d = post(exercise="heel_slide")
assert d["next_session_action"] == "progress", d
assert post(exercise="sit_to_stand", week=2)["next_exercise"] in server.EXERCISES

# ---------------------------------------------------------------- rule agent: memory, question, rotation
for p in (3, 3):
    post(pain_score=p, patient_id="trend")
d = post(pain_score=3, patient_id="trend")
assert d["next_session_action"] == "downgrade" and d["agent_mode"] == "rules" and d["question"] and d["clinician_report"]
assert any(x["kind"] == "tool" for x in d["agent_log"]) and d["agent_log"][-1]["kind"] == "final"

for _ in range(2):
    post(patient_id="rot")
d = post(patient_id="rot")
assert d["next_exercise"] == "seated_flexion", d["next_exercise"]  # rotated off mini_squat
assert len(c.get("/api/decisions", params={"patient_id": "rot"}).json()) == 3
assert c.get("/api/exercises").json()["mini_squat"]["muscles"]
assert c.get("/api/exercises").json()["slr"]["legacy"] == "heel_slide"

assert c.get("/api/next", params={"patient_id": "nobody", "week": 4}).json()["source"] == "default"
n = c.get("/api/next", params={"patient_id": "rot", "week": 4}).json()
assert n["source"] == "agent" and n["exercise"] == "seated_flexion" and n["action"] == "progress", n
assert c.get("/api/next", params={"patient_id": "rot", "week": 1}).json()["exercise"] == "mini_squat"

post(pain_score=7, patient_id="pz")
pz = c.get("/api/next", params={"patient_id": "pz", "week": 4}).json()
assert pz["action"] == "pause" and pz["target_reps"] == 0 and pz["max_flexion_deg"] <= 30, pz

d = post(patient_id="ans", pain_score=3, last_answer="slight pain")
assert any(x["kind"] == "memory" for x in d["agent_log"]) and "slight pain" in d["clinician_report"]
assert c.get("/api/next", params={"patient_id": "ans", "week": 4}).json()["question"]

# ---------------------------------------------------------------- reference templates
pts = [[i / 20, 45 * (i / 20)] for i in range(21)]
r = c.post("/api/reference", json={"exercise": "mini_squat", "view": "front", "label": "Coach demo",
                                   "points": pts, "peak": 45.0, "duration_sec": 2.4})
assert r.status_code == 200 and r.json()["ok"], r.text
got = c.get("/api/reference", params={"exercise": "mini_squat"}).json()
assert got["source"] == "reference" and len(got["points"]) == 21 and got["label"] == "Coach demo", got
assert c.get("/api/reference", params={"exercise": "slr"}).json()["source"] == "none"
assert c.post("/api/reference", json={"exercise": "deadlift", "view": "front", "points": pts,
                                      "peak": 45, "duration_sec": 2}).status_code == 422
assert c.post("/api/reference", json={"exercise": "slr", "view": "side", "points": [[0, 1], [1.4, 30]],
                                      "peak": 30, "duration_sec": 1}).status_code == 422
# legacy id accepted on the template endpoint too
assert c.post("/api/reference", json={"exercise": "heel_slide", "view": "side", "points": pts,
                                      "peak": 45, "duration_sec": 2}).status_code == 200

# ---------------------------------------------------------------- onboarding: real PDF -> guarded plan
pdf = make_mock_pdf.make(week=4, side="L", flex=60)  # asks for 60 deg, phase 2 cap is 45
r = c.post("/api/onboarding", files={"file": ("Simulated_ACL_Week4_Left.pdf", pdf, "application/pdf")})
assert r.status_code == 200, r.text
p = r.json()
assert p["post_op_week"] == 4, p
assert p["surgical_side"] == "L", p
assert p["max_flexion_deg"] == 45, p          # clamped down from 60
assert p["max_slr_deg"] == 45
assert {w["exercise"] for w in p["weekly_plan"]} == {"slr", "mini_squat", "seated_flexion"}, p["weekly_plan"]
assert all(w["max_angle_deg"] <= 45 for w in p["weekly_plan"]), p["weekly_plan"]
assert p["contraindications"] and p["source_document"].endswith(".pdf")

# week hint wins when the document is unreadable, and never widens the cap
r = c.post("/api/onboarding", files={"file": ("scan.pdf", b"%PDF-1.4 not really a pdf", "application/pdf")},
           data={"post_op_week_hint": "7"})
assert r.status_code == 200, r.text
p = r.json()
assert p["post_op_week"] == 7 and p["max_flexion_deg"] <= 75, p
assert len(p["weekly_plan"]) == 3

# a document can never push the phase window open
r = c.post("/api/onboarding", files={"file": ("x.pdf", make_mock_pdf.make(week=1, flex=120), "application/pdf")})
assert r.status_code == 200 and r.json()["max_flexion_deg"] <= 30, r.json()

# ---------------------------------------------------------------- nudge: honest when unconfigured
r = c.post("/api/nudge/demo", json={"patient_id": "t", "channel": "telegram"})
assert r.status_code == 200, r.text
j = r.json()
assert j["ok"] is True and j["delivered"] is False and "TELEGRAM_BOT_TOKEN" in j["detail"], j
assert j["message"] and j["sent_at"]
assert c.post("/api/nudge/demo", json={"patient_id": "t", "channel": "pigeon"}).json()["delivered"] is False

# ---------------------------------------------------------------- misc
assert c.get("/api/health").json()["agent"] == "rules"
assert "KinePilot API" in c.get("/").text  # English notice, not the legacy Chinese page
if (server.ROOT / "web").exists():  # the legacy Chinese UI is optional
    assert c.get("/legacy/").status_code == 200

# ---------------------------------------------------------------- samples
fr = [[i * 33, 10.0 + i, 0.01, .5, .5, .5, .6, .5, .8] for i in range(8)]
ok = c.post("/api/samples", json={"items": [{"subject": "s1", "label": "valgus", "frames": fr}]})
assert ok.status_code == 200 and ok.json()["counts"] == {"s1/valgus": 1}, ok.text
assert c.post("/api/samples", json={"items": [{"subject": "s1", "label": "nope", "frames": fr}]}).status_code == 422
assert c.post("/api/samples", json={"items": [{"subject": "../x", "label": "correct", "frames": fr}]}).status_code == 422
assert c.get("/api/samples/summary").json() == {"s1/valgus": 1}

print("ALL OK")
