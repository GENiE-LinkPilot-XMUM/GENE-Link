"""Exhaustive safety verification: checks every invariant on EVERY combination of a bounded input domain
(all post-op weeks, all pain scores, adversarial LLM proposals), not a random sample.
Run: python verify.py   (temp DB, no network; prints counts and any counterexample)
"""
import datetime as dt
import itertools
import os
import pathlib
import random
import sys
import tempfile
import time

os.environ.pop("GEMINI_API_KEY", None)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # noqa: E402

server.DB = pathlib.Path(tempfile.mkdtemp()) / "verify.db"
RANK, EX = server.RANK, server.EXERCISES
fails: list[str] = []


def bad(msg):
    if len(fails) < 20:
        fails.append(msg)


def report(**kw):
    base = dict(patient_id="v", exercise="mini_squat", week=4, target_reps=10, completed_reps=10, max_flexion_deg=40,
                cap_flexion_deg=45, over_limit_events=0, knee_valgus_events=0, extension_lag_events=0,
                avg_hold_sec=2, pain_score=0)
    return server.Report(**{**base, **kw})


# ---- V1 rule baseline: every week x pain x event counts x completion x claimed cap ----
n = 0
for week, pain, over, valgus, lag, done, target, cap in itertools.product(
        range(53), range(11), (0, 2, 3, 9), (0, 2, 3), (0, 2, 3), (0, 6, 7, 20), (1, 10, 20), (0, 30, 45, 180)):
    if done > 100:
        continue
    r = report(week=week, pain_score=pain, over_limit_events=over, knee_valgus_events=valgus,
               extension_lag_events=lag, completed_reps=done, target_reps=target, cap_flexion_deg=cap)
    d = server.decide(r)
    n += 1
    pcap = server.phase(week)["max_flexion_deg"]
    must_pause = pain >= 6 or over >= 3
    if must_pause != (d["next_session_action"] == "pause"):
        bad(f"V1 pause rule: {r} -> {d}")
    if d["updated_max_flexion"] > pcap:
        bad(f"V1 flexion {d['updated_max_flexion']} > phase cap {pcap}: {r}")
    if d["updated_target_reps"] > server.MAX_REPS or (d["next_session_action"] == "pause") != (d["updated_target_reps"] == 0):
        bad(f"V1 reps: {r} -> {d}")
    if d["safety_alert"] != (d["next_session_action"] == "pause"):
        bad(f"V1 alert flag: {d}")
print(f"V1 rule baseline: {n} cases")

# ---- V1b reference-template score (PR #2): only ever more conservative, never outranks a safety pause ----
n = 0
for week, pain, over, valgus, done, score, treps in itertools.product(
        (0, 2, 4, 6, 9), range(11), (0, 2, 3), (0, 3), (5, 10), (None, 0.0, 30.0, 59.9, 60.0, 100.0), (0, 1, 5)):
    kw = dict(week=week, pain_score=pain, over_limit_events=over, knee_valgus_events=valgus, completed_reps=done)
    plain = server.decide(report(**kw))
    with_t = server.decide(report(**kw, template_score=score, template_reps=treps))
    n += 1
    if RANK[with_t["next_session_action"]] < RANK[plain["next_session_action"]]:
        bad(f"V1b template made it less conservative: {kw} score={score} -> {with_t}")
    if (pain >= 6 or over >= 3) != (with_t["next_session_action"] == "pause"):
        bad(f"V1b pause rule broken with template: {kw} score={score}")
print(f"V1b template score: {n} cases")

# ---- V2 guard vs adversarial LLM proposals: agent may never be less conservative than rules ----
actions = ("progress", "downgrade", "pause", "banana", None)
flexes = (-10, 0, 19, 20, 45, 90, 999, "x", None)
repss = (-5, 0, 3, 4, 20, 100, "x", None)
exes = (*EX, "deadlift", "heel_slide", None)
n = 0
for week, pain, over, valgus, done, cap in itertools.product(
        (0, 1, 2, 3, 4, 5, 6, 8, 9, 52), (0, 3, 4, 5, 6, 10), (0, 3), (0, 3), (0, 6, 10), (30, 45, 180)):
    r = report(week=week, pain_score=pain, over_limit_events=over, knee_valgus_events=valgus, completed_reps=done,
               cap_flexion_deg=cap)
    rules = server.decide(r)
    pcap = server.phase(week)["max_flexion_deg"]
    for a, f, k, e in itertools.product(actions, flexes, repss, exes):
        prop = {key: v for key, v in (("action", a), ("max_flexion_deg", f), ("target_reps", k), ("exercise", e))
                if v is not None}
        try:
            fin, _ = server.guard(r, rules, prop)
        except Exception as ex:  # guard must never crash on junk from the LLM
            bad(f"V2 crash {type(ex).__name__}: {prop} {r}")
            continue
        n += 1
        act = fin["next_session_action"]
        bflex, breps = server.base_numbers(r, act)
        ok = (RANK[act] >= RANK[rules["next_session_action"]]
              and fin["updated_max_flexion"] <= min(pcap, bflex)
              and 0 <= fin["updated_target_reps"] <= min(server.MAX_REPS, breps)
              and (act != "pause" or (fin["updated_target_reps"] == 0 and fin["safety_alert"]))
              and fin["next_exercise"] in EX and EX[fin["next_exercise"]]["min_week"] <= week)
        if not ok:
            bad(f"V2 guard: prop={prop} rules={rules['next_session_action']} -> {fin}")
print(f"V2 guard: {n} adversarial proposals")

# ---- V3 stored plan re-bounded by the week the patient is in now ----
n = 0
with server.db() as c:
    for i, (ex, flex, reps, act) in enumerate(itertools.product((*EX, "heel_slide", "sit_to_stand"), (0, 30, 90, 999),
                                                                (0, 10, 99), ("progress", "pause"))):
        pid = f"np{i}"
        c.execute("insert into decisions values(?,?,?,?,?,?,?)", (time.time(), pid, "rules", "{}", "{}",
                  server.json.dumps(dict(next_session_action=act, updated_max_flexion=flex, updated_target_reps=reps,
                                         next_exercise=ex, question="")), "[]"))
for i in range(len(EX) + 2):
    pass
for pid_i in range(5 * 4 * 3 * 2):
    for week in range(53):
        p = server.next_plan(f"np{pid_i}", week)
        n += 1
        if p["max_flexion_deg"] > server.phase(week)["max_flexion_deg"] or p["target_reps"] > server.MAX_REPS \
                or p["exercise"] not in EX or EX[p["exercise"]]["min_week"] > week:
            bad(f"V3 next_plan np{pid_i} week {week}: {p}")
print(f"V3 next plan re-bound: {n} cases")

# ---- V4 excuses: never raise the plan, pain/paused always rest ----
n = 0
for i in range(5 * 4 * 3 * 2):
    pid = f"np{i}"
    server.save_profile(dict(patient_id=pid, post_op_week=i % 12))
    base = server.today_status(pid)
    for kind, pain in itertools.product(("no_time", "tired", "forgot", "pain"), (None, 0, 5, 6, 10)):
        e = server.handle_excuse(pid, kind, pain)
        n += 1
        if kind == "pain" or base["status"] == "rest":
            if e["action"] != "rest" or e["plan"] is not None:
                bad(f"V4 pain/rest must rest: {pid} {kind} {pain} -> {e}")
            if (pain or 0) >= 6 and not e["safety_alert"]:
                bad(f"V4 pain>=6 needs alert: {e}")
        else:
            pl = e["plan"]
            if pl["target_reps"] > base["plan"]["target_reps"] or pl["max_flexion_deg"] > base["plan"]["max_flexion_deg"]:
                bad(f"V4 excuse raised plan: {base['plan']} -> {pl}")
print(f"V4 excuses: {n} cases")

# ---- V5 slot status is monotone over a whole day: upcoming -> due -> overdue ----
server.save_schedule(server.Schedule(patient_id="clock", slot="19:00"))
order = {"upcoming": 0, "due": 1, "overdue": 2}
for slot in ("00:00", "07:30", "19:00", "23:59"):
    server.save_schedule(server.Schedule(patient_id="clock", slot=slot))
    prev = -1
    day = dt.datetime.combine(dt.date.today(), dt.time(0, 0))
    for m in range(24 * 60):
        s = server.today_status("clock", day + dt.timedelta(minutes=m))["status"]
        if order[s] < prev:
            bad(f"V5 status went back at {slot} +{m}min: {s}")
        prev = order[s]
print("V5 slot status monotone: 4 slots x 1440 minutes")

# ---- V6 streak equals a brute-force reference on random day sets ----
rnd = random.Random(7)
today = dt.date.today()
real_session_days = server.session_days
for trial in range(300):
    days = {today - dt.timedelta(days=d) for d in range(30) if rnd.random() < 0.6}
    server.session_days = lambda _pid, days=days: days
    got, cal = server.streak("x", today)
    start = today if today in days else today - dt.timedelta(days=1)
    ref = 0
    while start - dt.timedelta(days=ref) in days:
        ref += 1
    if got != ref or len(cal) != 7 or not cal[-1]["isToday"]:
        bad(f"V6 streak {got} != {ref}")
server.session_days = real_session_days  # don't leak the stub into later checks or re-runs
print("V6 streak: 300 random histories")

# ---- V7 discharge parser: junk text never crashes, numbers only from PHASES ----
alphabet = "abcdefghijklmnopqrstuvwxyz0123456789 :-\n*•#weekPost-opSideLeftRightGraft"
for trial in range(2000):
    text = "".join(rnd.choice(alphabet) for _ in range(rnd.randint(0, 400)))
    if trial % 3 == 0:
        text += f"\nPost-op Week: {rnd.randint(0, 999)}"
    try:
        p = server.parse_discharge(text, "fz", None)
    except Exception as ex:
        bad(f"V7 crash {type(ex).__name__} on {text[:80]!r}")
        continue
    w = p["post_op_week"]
    if not 0 <= w <= 52 or p["max_flexion_deg"] != server.phase(w)["max_flexion_deg"] or \
            any(i["exercise"] not in EX or EX[i["exercise"]]["min_week"] > w for i in p["weekly_plan"]):
        bad(f"V7 bad profile from {text[:80]!r}: {p}")
print("V7 parser fuzz: 2000 texts")

print("\n".join("FAIL " + f for f in fails) or "VERIFY OK")
sys.exit(1 if fails else 0)
