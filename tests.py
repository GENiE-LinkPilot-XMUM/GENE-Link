import os, sys, pathlib, tempfile
os.environ.pop("GEMINI_API_KEY", None)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server
server.DB = pathlib.Path(tempfile.mkdtemp()) / "t.db"
from fastapi.testclient import TestClient
c = TestClient(server.app)
base = dict(patient_id="t", week=4, target_reps=10, completed_reps=10, max_flexion_deg=40, cap_flexion_deg=45,
            over_limit_events=0, knee_valgus_events=0, avg_hold_sec=2, pain_score=0)
def post(**kw):
    r = c.post("/api/agent/analyze", json={**base, **kw}); assert r.status_code == 200, r.text; return r.json()
def err(**kw): return c.post("/api/agent/analyze", json={**base, **kw}).status_code
# rule baselines unchanged
assert post()["next_session_action"] == "progress"
assert post(pain_score=6)["next_session_action"] == "pause" and post(pain_score=6)["updated_target_reps"] == 0
assert post(knee_valgus_events=3)["next_session_action"] == "downgrade"
assert err(exercise="deadlift") == 422 and err(pain_score=11) == 422
# guard: LLM proposal tries to be riskier than rules -> vetoed/clamped
r = server.Report(**{**base, "pain_score": 6}); rules = server.decide(r)
f, n = server.guard(r, rules, dict(action="progress", max_flexion_deg=90, target_reps=20, exercise="seated_flexion"))
assert f["next_session_action"] == "pause" and f["updated_target_reps"] == 0 and f["next_exercise"] == "mini_squat" and any("VETO" in x for x in n), (f, n)
r = server.Report(**base); rules = server.decide(r)
f, n = server.guard(r, rules, dict(action="progress", max_flexion_deg=90, target_reps=20, exercise="mini_squat"))
assert f["updated_max_flexion"] == rules["updated_max_flexion"] and f["updated_target_reps"] == rules["updated_target_reps"] and any("CLAMP" in x for x in n)
f, n = server.guard(r, rules, dict(action="downgrade", max_flexion_deg=30, target_reps=6, exercise="seated_flexion", reason="x"))
assert f["next_session_action"] == "downgrade" and f["updated_max_flexion"] == 30 and f["updated_target_reps"] == 6
r2 = server.Report(**{**base, "week": 1}); f, n = server.guard(r2, server.decide(r2), dict(exercise="seated_flexion"))
assert f["next_exercise"] == "mini_squat" and any("VETO exercise" in x for x in n)
f, n = server.guard(r, rules, {"action": "banana"}); assert f["next_session_action"] == "progress"
# rule agent: pain trending up while rules say progress -> downgrade, with log + question + report
for p in (3, 3): post(pain_score=p, patient_id="trend")
d = post(pain_score=3, patient_id="trend")
assert d["next_session_action"] == "downgrade" and d["agent_mode"] == "rules" and d["question"] and d["clinician_report"], d
assert any(x["kind"] == "tool" for x in d["agent_log"]) and d["agent_log"][-1]["kind"] == "final"
# exercise rotation after two progress sessions
for _ in range(2): post(patient_id="rot")
d = post(patient_id="rot"); assert d["next_exercise"] == "seated_flexion", d["next_exercise"]
assert len(c.get("/api/decisions", params={"patient_id": "rot"}).json()) == 3 and c.get("/api/exercises").json()["mini_squat"]["muscles"]
# next-session loading: /api/next returns the agent's guarded plan, re-bounded by week
assert c.get("/api/next", params={"patient_id": "nobody", "week": 4}).json()["source"] == "default"
n = c.get("/api/next", params={"patient_id": "rot", "week": 4}).json()
assert n["source"] == "agent" and n["exercise"] == "seated_flexion" and n["action"] == "progress", n
assert c.get("/api/next", params={"patient_id": "rot", "week": 1}).json()["exercise"] == "mini_squat"  # not allowed yet
assert c.get("/api/next", params={"patient_id": "rot", "week": 1}).json()["max_flexion_deg"] <= server.phase(1)["max_flexion_deg"]
p = c.get("/api/next", params={"patient_id": "t", "week": 4}).json()
post(pain_score=7, patient_id="pz"); pz = c.get("/api/next", params={"patient_id": "pz", "week": 4}).json()
assert pz["action"] == "pause" and pz["target_reps"] == 0 and pz["max_flexion_deg"] <= 30, pz
d = post(patient_id="ans", pain_score=3, last_answer="slight pain")
assert any(x["kind"] == "memory" for x in d["agent_log"]) and "slight pain" in d["clinician_report"]
assert c.get("/api/next", params={"patient_id": "ans", "week": 4}).json()["question"]
print("ALL OK")
# contract v2: canonical ids, legacy aliases, extension lag
assert post(exercise="slr")["next_exercise"] in server.EXERCISES and post(exercise="heel_slide")["next_exercise"] == "seated_flexion"
assert post(extension_lag_events=3)["next_session_action"] == "downgrade"
h = c.get("/api/history", params={"patient_id": "t"}).json()[0]; assert h["extension_lag"] == 3 and h["cap_flex"] == 45, h
# sample recording: keypoints-only samples validated and appended; bad labels/ids rejected
server.SAMPLES = server.DB.parent / "data" / "samples.jsonl"
fr = [[i * 33, 10.0 + i, 0.01, .5, .5, .5, .6, .5, .8] for i in range(8)]
ok = c.post("/api/samples", json={"items": [{"subject": "s1", "label": "valgus", "frames": fr}]})
assert ok.status_code == 200 and ok.json()["counts"] == {"s1/valgus": 1}, ok.text
assert c.post("/api/samples", json={"items": [{"subject": "s1", "label": "nope", "frames": fr}]}).status_code == 422
assert c.post("/api/samples", json={"items": [{"subject": "../x", "label": "correct", "frames": fr}]}).status_code == 422
assert c.get("/api/samples/summary").json() == {"s1/valgus": 1}
print("SAMPLES OK")
# onboarding PDF -> profile, plan numbers come from PHASES only
pdf = pathlib.Path(__file__).parent / "samples" / "Simulated_ACL_Week4_Discharge.pdf"
assert c.get("/api/dashboard", params={"patient_id": "ob"}).status_code == 404
o = c.post("/api/onboarding", files={"file": (pdf.name, pdf.read_bytes(), "application/pdf")}, data={"patient_id": "ob"})
assert o.status_code == 200, o.text; o = o.json()
assert o["post_op_week"] == 4 and o["surgical_side"] == "L" and o["patient_name"].startswith("Alex") and o["max_flexion_deg"] == 45, o
assert {p["exercise"] for p in o["weekly_plan"]} == {"slr", "mini_squat", "seated_flexion"} and len(o["contraindications"]) >= 3
o1 = c.post("/api/onboarding", files={"file": (pdf.name, pdf.read_bytes(), "application/pdf")}, data={"patient_id": "ob1", "post_op_week_hint": "1"}).json()
assert o1["post_op_week"] == 1 and "seated_flexion" not in {p["exercise"] for p in o1["weekly_plan"]}
assert c.post("/api/onboarding", files={"file": ("x.pdf", b"not a pdf", "application/pdf")}).status_code == 400
# dashboard + streak + nudge preview (no channel env configured in tests)
post(patient_id="ob"); dsh = c.get("/api/dashboard", params={"patient_id": "ob"}).json()
assert dsh["streakDays"] == 1 and dsh["streakCalendar"][-1]["isToday"] and dsh["streakCalendar"][-1]["completed"] and dsh["profile"]["patient_id"] == "ob"
import datetime as dt
assert server.streak("ob", dt.date.today() + dt.timedelta(days=1))[0] == 1  # yesterday counts: at risk, not lost
assert server.streak("ob", dt.date.today() + dt.timedelta(days=2))[0] == 0
for k in ("TELEGRAM_BOT_TOKEN", "SMTP_HOST"): os.environ.pop(k, None)
nd = c.post("/api/nudge/demo", json={"patient_id": "ob", "channel": "telegram"}).json()
assert nd["channel"] == "mock_preview" and "Alex" in nd["message"] and "1-day" in nd["message"], nd
assert c.post("/api/nudge/demo", json={"channel": "sms"}).status_code == 422
assert "pause" in c.post("/api/nudge/demo", json={"patient_id": "pz"}).json()["message"]
# MCP tools call the same guarded code
import mcp_server as m
assert m.phase_limits(4)["max_slr_deg"] == 45 and "seated_flexion" not in m.list_exercises(1)
d = m.analyze_session("mcp", "slr", 4, 10, 10, 40, pain_score=7, over_limit_events=0)
assert d["next_session_action"] == "pause" and d["updated_target_reps"] == 0
assert m.onboard_from_pdf(str(pdf), "mcp")["post_op_week"] == 4 and m.patient_history("mcp")["streak_days"] == 1
assert m.recent_decisions("nobody") == {"patient_id": "nobody", "decisions": []}
# send failure: no crash, no token in the error text
os.environ.update(TELEGRAM_BOT_TOKEN="SECRET123", TELEGRAM_CHAT_ID="1")
def boom(*a, **k): raise OSError("https://api.telegram.org/botSECRET123/sendMessage unreachable")
server.urllib.request.urlopen = boom
try:
    m.send_reminder("ob"); raise AssertionError("should fail")
except RuntimeError as e:
    assert "SECRET123" not in str(e) and "OSError" in str(e)
r = c.post("/api/nudge/demo", json={"patient_id": "ob"}); assert r.status_code == 502 and "SECRET123" not in r.text
for k in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"): os.environ.pop(k)
print("V2 OK")
