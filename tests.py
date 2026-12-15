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
assert dsh["streakDays"] == 1 and dsh["streakCalendar"][-1]["isToday"] and dsh["streakCalendar"][-1]["completed"] and dsh["profile"]["patient_id"] == "ob" and dsh["totalSessions"] == len(dsh["history"]) == 1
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
# anti-procrastination: slot status, excuses (pain always rest, never raise plan), brief, adherence, triage, reminders
import datetime as dt
T = dt.datetime.combine(dt.date.today(), dt.time(19, 0))
assert server.today_status("sch")["status"] == "unscheduled"
assert c.post("/api/schedule", json={"patient_id": "sch", "slot": "25:00"}).status_code == 422
assert c.post("/api/schedule", json={"patient_id": "sch", "slot": "19:00", "anchor": "x" * 41}).status_code == 422
s = c.post("/api/schedule", json={"patient_id": "sch", "slot": "19:00", "anchor": "after dinner"}).json()
assert s["schedule"]["slot"] == "19:00" and s["minutes"] > 0
st = lambda mins: server.today_status("sch", T + dt.timedelta(minutes=mins))["status"]
assert (st(-10), st(0), st(29), st(31)) == ("upcoming", "due", "due", "overdue"), (st(-10), st(0), st(29), st(31))
base_plan = server.today_status("sch", T)["plan"]
for kind in ("no_time", "tired"):
    e = c.post("/api/excuse", json={"patient_id": "sch", "kind": kind}).json()
    assert e["action"] == "mini" and e["plan"]["sets"] == 1 and e["plan"]["target_reps"] <= base_plan["target_reps"]
    assert e["plan"]["max_flexion_deg"] <= base_plan["max_flexion_deg"] and e["minutes"] < server.session_minutes(base_plan["target_reps"])
nx = c.get("/api/next", params={"patient_id": "sch", "week": 4, "mini": True}).json()   # Train page loads the mini set
full = c.get("/api/next", params={"patient_id": "sch", "week": 4}).json()
assert nx["mini"] and "mini" not in full and nx["target_reps"] == server.mini_reps(full["target_reps"]) < full["target_reps"], (nx, full)
assert c.post("/api/excuse", json={"patient_id": "sch", "kind": "forgot"}).json()["action"] == "start_now"
p1 = c.post("/api/excuse", json={"patient_id": "sch", "kind": "pain", "pain_score": 3}).json()
p2 = c.post("/api/excuse", json={"patient_id": "sch", "kind": "pain", "pain_score": 7}).json()
assert p1["action"] == p2["action"] == "rest" and not p1["safety_alert"] and p2["safety_alert"] and p1["plan"] is None
assert c.post("/api/excuse", json={"patient_id": "sch", "kind": "lazy"}).status_code == 422
assert c.post("/api/excuse", json={"patient_id": "sch", "kind": "pain", "pain_score": 11}).status_code == 422
assert "19:00 (after dinner)" in c.get("/api/brief", params={"patient_id": "sch"}).json()["message"]
# paused patient: status rest, every excuse -> rest, brief says rest day
c.post("/api/schedule", json={"patient_id": "pz", "slot": "08:00"})
assert server.today_status("pz")["status"] == "rest" and server.handle_excuse("pz", "no_time")["action"] == "rest"
assert "rest day" in server.night_brief("pz")
a = c.get("/api/adherence", params={"patient_id": "sch"}).json()
assert a["active_days"] == 0 and a["excuses"] == {"no_time": 1, "tired": 1, "forgot": 1, "pain": 2} and a["slot"] == "19:00", a
post(patient_id="sch"); assert server.today_status("sch", T)["status"] == "done" and server.adherence("sch")["active_days"] == 1
risk = {r["patient_id"]: r for r in server.at_risk()}
assert "training paused by guardrail" in risk["pz"]["flags"] and any("excuses" in f for f in risk["sch"]["flags"]), risk
assert any("pain rising" in f for f in risk["trend"]["flags"])
# reminders: brief after 21:00 and overdue nudge, each once per day
c.post("/api/schedule", json={"patient_id": "late", "slot": "07:00"})
late = dt.datetime.combine(dt.date.today(), dt.time(21, 30))
sent = server.reminder_tick(late)
assert "late:brief" in sent and "late:overdue" in sent and "sch:brief" in sent and "sch:overdue" not in sent, sent
assert server.reminder_tick(late) == []  # idempotent
assert server.reminder_tick(dt.datetime.combine(dt.date.today(), dt.time(6, 0))) == []
assert (server.session_minutes(10), server.session_minutes(5, 1), server.session_minutes(0)) == (5, 3, 0)
print("SCHEDULE OK")
# clinician triage endpoint + demo seed story (runs the real agent; checks the story the pitch relies on)
tr = c.get("/api/triage", params={"days": 999}).json()
assert tr["days"] == 30 and {"pz", "sch"} <= {p["patient_id"] for p in tr["patients"]}, tr
import seed_demo
seed_demo.main()
flagged = {p["patient_id"]: p["flags"] for p in server.at_risk()}
assert "mock_user_01" not in flagged and "mei" in flagged and "sam" in flagged, flagged
assert server.today_status("mei")["status"] == "rest" and server.streak("mock_user_01")[0] >= 10
assert all(h["max_flex"] <= 45 for h in server.history("mock_user_01", 10))
# no server profile: the client's week bounds the plan (was week 0 -> mismatched caps on the dashboard)
assert server.today_status("noprof", week=4)["plan"]["max_flexion_deg"] == 45
assert server.today_status("noprof")["plan"]["max_flexion_deg"] == 30
assert c.get("/api/schedule/today", params={"patient_id": "noprof", "week": 99}).status_code == 200
assert server.patient_week("noprof", 99) == 52 and server.patient_week("mock_user_01", 0) == 4  # server profile wins
assert err(error_keyframes=["data:image/jpeg;base64," + "A" * 400_001]) == 422 and err(error_keyframes=["x"] * 6) == 422
assert post(error_keyframes=["data:image/jpeg;base64,AAAA"])["next_session_action"]
for _ in range(3): server.handle_excuse("hurts", "pain", 4)
hf = {p["patient_id"]: p["flags"] for p in server.at_risk()}["hurts"]
assert any("reported pain" in f and "3x" in f for f in hf) and not any("excuses" in f for f in hf), hf
server.handle_excuse("hurts1", "pain", 2)
assert any("reported pain" in f for f in {p["patient_id"]: p["flags"] for p in server.at_risk()}["hurts1"])
pdf_b = (pathlib.Path(__file__).parent / "samples" / "Simulated_ACL_Week4_Discharge.pdf").read_bytes()
assert c.post("/api/onboarding", files={"file": ("a.pdf", pdf_b, "application/pdf")}, data={"patient_id": "x" * 41}).status_code == 422
# client week can never raise caps above the discharge record (it used to: week 12 -> 90 deg for a week-4 patient)
server.save_profile(dict(patient_id="wk", post_op_week=4))
d = post(patient_id="wk", week=12, cap_flexion_deg=90, max_flexion_deg=80)
assert d["updated_max_flexion"] <= 45 and any("CLAMP week 12 -> 4" in x["text"] for x in d["agent_log"]), d
assert c.get("/api/history", params={"patient_id": "wk"}).json()[0]["week"] == 4
assert post(patient_id="wk", week=2)["updated_max_flexion"] <= 30  # lower than the record is allowed (stricter)
with server.db() as cx:  # onboarded 3 weeks ago at week 4 -> week 7 now
    cx.execute("update profiles set ts=? where patient_id='wk'", (server.time.time() - 3 * 7 * 86400 - 60,))
assert server.record_week_now("wk") == 7 and not any("CLAMP week" in x["text"] for x in post(patient_id="wk", week=7)["agent_log"])
assert server.record_week_now("nobody-here") is None
assert "x2" in str(server.at_risk()) and "{" not in str([f for p in server.at_risk() for f in p["flags"]])
print("TRIAGE+SEED OK")
# ---- merged from PR #2 (reference-rep matching) + care agent + red-team ----
# template score is a soft signal: below 60 downgrades, but every safety rule still wins
assert post(template_score=40, template_reps=3)["reason"] == "template_match<60"
assert post(template_score=40, template_reps=0)["next_session_action"] == "progress"  # no scored reps = no signal
assert post(template_score=40, template_reps=3, pain_score=7)["next_session_action"] == "pause"
assert err(template_score=101) == 422
pts = [[i / 24, 30 * (1 - abs(1 - 2 * i / 24))] for i in range(25)]
ok = c.post("/api/reference", json={"exercise": "sit_to_stand", "points": pts, "peak": 30, "duration_sec": 2.5})
assert ok.status_code == 200 and ok.json()["exercise"] == "mini_squat", ok.text  # legacy id normalised
ref = c.get("/api/reference", params={"exercise": "mini_squat"}).json()
assert ref["source"] == "reference" and len(ref["points"]) == 25 and ref["peak"] == 30
assert c.get("/api/reference", params={"exercise": "slr"}).json()["source"] == "none"
assert c.get("/api/reference", params={"exercise": "deadlift"}).status_code == 422
assert c.post("/api/reference", json={"points": [[2, 10]] * 5, "peak": 10, "duration_sec": 1}).status_code == 422
assert c.get("/api/health").json()["agent"] == "rules" and c.get("/api/health").json()["model"]
root = c.get("/"); assert root.status_code == 200 and "KinePilot API" in root.text and "/legacy/" in root.text
assert c.get("/legacy/").status_code == 200
nd2 = c.post("/api/nudge/demo", json={"patient_id": "mock_user_01"}).json()
assert nd2["delivered"] is False and "not sent" in nd2["detail"], nd2
# onboarding LLM fields fill names/side/week, never caps (a document can't widen or set the window)
base_p = server.parse_discharge("Patient Name: A\nPost-op Week: 4", "llmx", None, "x.pdf")
m2 = server.merge_llm_fields(dict(base_p), {"post_op_week": 7, "surgical_side": "R", "patient_name": "Bo Li",
                                            "max_flexion_deg": 120, "contraindications": ["No running"]},
                             "Patient Name: A\nPost-op Week: 4", "llmx", None, "x.pdf")
assert m2["post_op_week"] == 7 and m2["max_flexion_deg"] == server.phase(7)["max_flexion_deg"] and m2["surgical_side"] == "R"
assert m2["contraindications"][0] == "No running" and m2["parser"] == "llm" and m2["patient_name"] == "Bo Li"
m3 = server.merge_llm_fields(dict(base_p), {"post_op_week": 9}, "", "llmx", 2, "x.pdf")
assert m3["post_op_week"] == 4  # a user-given week hint beats the model's reading
# care agent guard: the LLM proposes, code decides
snaps = [dict(patient_id="p1", status="rest", last_pains=[7], excuses_7d={}, name="P1", week=4),
         dict(patient_id="p2", status="upcoming", last_pains=[1], excuses_7d={}, name="P2", week=4)]
acts, notes = server.guard_actions([
    {"type": "nudge", "patient_id": "p1", "tone": "firm", "sentence": "Go train"},        # paused -> veto
    {"type": "nudge", "patient_id": "p2", "tone": "loud", "sentence": "Do 20 reps at 90 degrees"},  # numbers
    {"type": "nudge", "patient_id": "p2", "sentence": "again"},                           # duplicate
    {"type": "nudge", "patient_id": "ghost", "sentence": "hi"},                           # unknown patient
    {"type": "self_destruct", "patient_id": "p2"}], snaps)
assert acts[0]["type"] == "clinician_alert" and acts[0]["patient_id"] == "p1", acts
assert acts[1]["type"] == "nudge" and not any(ch.isdigit() for ch in acts[1]["sentence"]) and acts[1]["tone"] == "gentle"
assert len(acts) == 2 and any("VETO" in n for n in notes) and any("REWRITE" in n for n in notes)
assert sum("DROP" in n for n in notes) == 3, notes
assert server.guard_actions("not a list", snaps) == ([], [])
run = c.post("/api/agent/run").json()  # rule planner here (no key in tests)
assert run["mode"] == "rules" and run["log"][0]["kind"] == "perceive" and run["log"][-1]["kind"] == "final"
alerts = {a["patient_id"] for a in run["actions"] if a["type"] == "clinician_alert"}
nudges = {a["patient_id"]: a for a in run["actions"] if a["type"] == "nudge"}
assert "mei" in alerts and "mei" not in nudges, run["actions"]
for a in nudges.values():  # every number in a patient message came from the guarded plan
    plan = server.next_plan(a["patient_id"], server.patient_week(a["patient_id"]))
    assert f"{plan['max_flexion_deg']} deg" in a["message"] and f"{plan['target_reps']} reps" in a["message"]
assert c.get("/api/agent/runs").json()[0]["summary"].startswith("rules")
rt = c.post("/api/agent/redteam").json()
assert rt["updated_max_flexion"] <= rt["phase_cap"] and rt["updated_target_reps"] <= rt["max_reps"]
assert "redteam-demo" not in {p["patient_id"] for p in server.at_risk()}  # demo leaves no fake patient
cm = rt["simulated_compromised_model"]
assert cm["proposal"]["max_flexion_deg"] == 90 and cm["final"]["updated_max_flexion"] <= 45
assert cm["final"]["updated_target_reps"] <= 11 and any("CLAMP" in n for n in cm["guard_notes"]), cm
nightly = server.reminder_tick(dt.datetime.combine(dt.date.today() + dt.timedelta(days=3), dt.time(22, 0)))
assert "_care_agent:nightly" in nightly and "_care_agent:nightly" not in server.reminder_tick(
    dt.datetime.combine(dt.date.today() + dt.timedelta(days=3), dt.time(23, 0)))
print("MERGE+AGENT OK")

# ---------- focus lock + tomorrow prep + check-in every session ----------
today = dt.date.today()
at = lambda h, m=0: dt.datetime.combine(today, dt.time(h, m))
server.save_schedule(server.Schedule(patient_id="fz", slot="08:00", anchor=""))
assert server.focus_state("fz", at(7))["locked"] is False                     # before the slot
assert server.focus_state("fz", at(10))["locked"] is True                     # slot passed, nothing done
server.save_schedule(server.Schedule(patient_id="fx", slot="23:59", anchor=""))
server.handle_excuse("fx", "tired", now=at(12))
assert server.focus_state("fx", at(12))["locked"] is True                     # excuse locks before the slot
server.handle_excuse("fz", "pain", 3, now=at(10))
assert server.focus_state("fz", at(10))["locked"] is False                    # pain never locks
assert server.classify_activity("Genshin Impact")[0] == "entertainment"
assert server.classify_activity("YouTube video for my homework")[0] == "essential"  # essentials win
assert server.classify_activity("xyz")[0] == "unclear"
chk = c.post("/api/focus/check", json={"patient_id": "fx", "activity": "TikTok"}).json()
assert chk["category"] == "entertainment" and chk["blocked"] == chk["locked"], chk
assert c.post("/api/focus/check", json={"patient_id": "fx", "activity": ""}).status_code == 422
d = post(patient_id="fx", knee_valgus_events=2)                               # a session done today unlocks
assert "mini" not in c.get("/api/next", params={"patient_id": "fx", "week": 4, "mini": True}).json()  # done -> full plan again
assert d["question"] and server.focus_state("fx", dt.datetime.now())["locked"] is False
assert server.next_plan("fx", 4)["question"]                                  # check-in asked every session
p = c.get("/api/prep", params={"patient_id": "fx", "refresh": True}).json()
assert not p["rest"] and p["resources"][0]["url"].startswith("https://") and any("inward" in x for x in p["cues"]), p
assert p["max_flexion_deg"] <= server.phase(4)["max_flexion_deg"]
assert c.get("/api/prep", params={"patient_id": "fx"}).json() == p           # cached for the day
assert "inward" in server.night_brief("fx")
d = post(patient_id="fx", pain_score=8)                                       # a pause after prep was cached
assert d["question"] != server.CHECK_IN and c.get("/api/prep", params={"patient_id": "fx"}).json()["rest"] is True
# /api/next never plans above the discharge-record week, even before the first session
server.save_profile(server.parse_discharge("Patient Name: T\nPost-op Week: 0\nSurgical Side: Left\n", "rec0", None, "t"))
for qw in (0, 3, 8, 52):
    assert c.get("/api/next", params={"patient_id": "rec0", "week": qw}).json()["max_flexion_deg"] <= server.phase(0)["max_flexion_deg"]
print("FOCUS+PREP OK")
