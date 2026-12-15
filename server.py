"""KinePilot backend: phase table + exercise whitelist + planning agent (Gemini tool-calling, rule fallback)
+ deterministic guardrails that always have the last word.
Run: python server.py  ->  http://localhost:8000
"""
import asyncio
import base64
import contextlib
import datetime as dt
import io
import json
import os
import re
import smtplib
import sqlite3
import sys
import time
import urllib.request
from email.message import EmailMessage
from pathlib import Path
from typing import Annotated

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

ROOT = Path(__file__).parent
DB = Path(os.environ.get("KINEPILOT_DB") or ROOT / "kinepilot.db")
MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")  # unverified: check it is still served

# MOCK phase table (demo only, not clinical). weeks_max -> (max_flexion_deg, default_reps)
PHASES = [(2, 30, 8), (4, 45, 10), (6, 60, 10), (8, 75, 12), (99, 90, 12)]
SLR_CAPS = [35, 45, 55, 60, 70]  # max SLR elevation per PHASES row (mirrors frontend/src/lib/exercises.ts)
MIN_FLEXION, MAX_REPS = 20, 20

# General references the exercise choice follows. The numeric caps above are demo values, NOT taken
# from these documents: Member C must verify them before any real use.
GUIDELINES = ("Wright RW et al. ACL Reconstruction Rehabilitation: MOON Guidelines. Sports Health 2015;7(3):239-243; "
              "Cooper R, Hughes M. Melbourne ACL Rehabilitation Guide 2.0 (2018); "
              "van Melick N et al. Br J Sports Med 2016;50:1506-1515")

# Exercise whitelist: the agent may only choose from here. Canonical IDs shared with frontend/.
EXERCISES = {
    "slr": {"min_week": 0, "muscles": ["quadriceps", "hip flexors"], "source": GUIDELINES},
    "mini_squat": {"min_week": 0, "muscles": ["quadriceps", "gluteus maximus", "hamstrings"], "source": GUIDELINES},
    "seated_flexion": {"min_week": 2, "muscles": ["hamstrings", "quadriceps"], "source": GUIDELINES},
}
# Old web/ client IDs. Different movements, kept only so the legacy page still posts; map to the closest canonical one.
LEGACY = {"heel_slide": "seated_flexion", "sit_to_stand": "mini_squat"}
ORDER = list(EXERCISES)
RANK = {"progress": 0, "downgrade": 1, "pause": 2}  # higher = more conservative


def phase(week: int) -> dict:
    for wmax, flex, reps in PHASES:
        if week <= wmax:
            return {"max_flexion_deg": flex, "target_reps": reps}
    raise ValueError(week)


def slr_cap(week: int) -> int:
    return next(s for (wmax, _, _), s in zip(PHASES, SLR_CAPS) if week <= wmax)


def canonical(v: str) -> str:
    v = LEGACY.get(v, v)
    if v not in EXERCISES:
        raise ValueError("exercise not in whitelist")
    return v


class Report(BaseModel):
    patient_id: str = "mock_user_01"
    exercise: str = "mini_squat"
    week: int = Field(ge=0, le=52)
    target_reps: int = Field(ge=1, le=MAX_REPS)
    completed_reps: int = Field(ge=0, le=100)
    max_flexion_deg: float = Field(ge=0, le=180)
    cap_flexion_deg: float = Field(ge=0, le=180)
    over_limit_events: int = Field(ge=0, le=1000)
    knee_valgus_events: int = Field(ge=0, le=1000)
    extension_lag_events: int = Field(0, ge=0, le=1000)
    avg_hold_sec: float = Field(ge=0, le=600)
    pain_score: int = Field(ge=0, le=10)
    error_keyframes: list[Annotated[str, Field(max_length=400_000)]] = Field([], max_length=5)  # JPEG data URLs
    last_answer: str = Field("", max_length=200)  # patient's answer to the agent's previous follow-up question

    @field_validator("exercise")
    @classmethod
    def _known(cls, v):
        return canonical(v)


def base_numbers(r: Report, action: str) -> tuple[int, int]:
    """Upper bound (flexion, reps) for an action. Nothing may exceed it."""
    cap = phase(r.week)["max_flexion_deg"]
    if action == "pause":
        return min(cap, 30), 0
    if action == "downgrade":
        return max(MIN_FLEXION, min(cap, int(r.cap_flexion_deg) - 10)), max(4, r.target_reps - 2)
    return min(cap, int(r.cap_flexion_deg) + 5), min(MAX_REPS, r.target_reps + 1)


def decide(r: Report) -> dict:
    """Rule baseline. All safety-relevant numbers are bounded by this, never by the LLM."""
    if r.pain_score >= 6 or r.over_limit_events >= 3:
        act, reason = "pause", "pain>=6" if r.pain_score >= 6 else "over_limit>=3"
    elif r.knee_valgus_events >= 3 or r.extension_lag_events >= 3 or r.completed_reps / r.target_reps < 0.7 or r.pain_score >= 4:
        act, reason = "downgrade", "quality"
    else:
        act, reason = "progress", "ok"
    flex, reps = base_numbers(r, act)
    return dict(safety_alert=act == "pause", next_session_action=act,
                updated_max_flexion=flex, updated_target_reps=reps, reason=reason)


def guard(r: Report, rules: dict, prop: dict) -> tuple[dict, list[str]]:
    """Agent proposal -> final plan. Agent may be more conservative than rules, never less."""
    notes = []
    act = prop.get("action")
    if act not in RANK:
        if prop:
            notes.append(f"unknown action {act!r} -> rules")
        act = rules["next_session_action"]
    if RANK[act] < RANK[rules["next_session_action"]]:
        notes.append(f"VETO {act}: rules require {rules['next_session_action']}")
        act = rules["next_session_action"]
    bflex, breps = base_numbers(r, act)
    flex, reps = bflex, breps
    for key, bound, name in (("max_flexion_deg", bflex, "flexion"), ("target_reps", breps, "reps")):
        try:
            v = int(prop[key])
        except (KeyError, TypeError, ValueError):
            continue
        if v > bound:
            notes.append(f"CLAMP {name} {v} -> {bound}")
            v = bound
        if name == "flexion":
            flex = max(MIN_FLEXION, v) if act != "pause" else bflex
        else:
            reps = max(4, v) if act != "pause" else 0
    ex = prop.get("exercise") or r.exercise
    if ex not in EXERCISES or EXERCISES[ex]["min_week"] > r.week or act == "pause":
        if prop.get("exercise") and ex != r.exercise:
            notes.append(f"VETO exercise {ex!r}")
        ex = r.exercise
    final = dict(rules, next_session_action=act, safety_alert=act == "pause",
                 updated_max_flexion=flex, updated_target_reps=reps, next_exercise=ex)
    if act != rules["next_session_action"] or (flex, reps) != (rules["updated_max_flexion"], rules["updated_target_reps"]):
        final["reason"] = prop.get("reason") or rules["reason"]
    return final, notes


FALLBACK = {
    "pause": "Pain or limit breaches are too high. Stop progression, rest, and consult your clinician.",
    "downgrade": "Form or completion slipped. Next session we lower the load: slow down, keep the knee over the toes.",
    "progress": "Solid session. Next session we add a little depth and one rep.",
}


def db():
    c = sqlite3.connect(DB)
    c.execute("create table if not exists sessions(ts real, patient_id text, week int, "
              "reps int, target int, max_flex real, valgus int, over int, hold real, pain int, action text)")
    c.execute("create table if not exists decisions(ts real, patient_id text, mode text, "
              "rules text, proposal text, final text, log text)")
    c.execute("create table if not exists profiles(patient_id text primary key, ts real, profile text)")
    c.execute("create table if not exists schedules(patient_id text primary key, slot text, anchor text, "
              "channel text, ts real)")
    c.execute("create table if not exists excuses(ts real, patient_id text, kind text, pain int)")
    c.execute("create table if not exists reminders(patient_id text, day text, kind text, "
              "primary key(patient_id, day, kind))")
    cols = {x[1] for x in c.execute("pragma table_info(sessions)")}
    for col, typ in (("exercise", "text"), ("cap_flex", "real"), ("extension_lag", "int")):
        if col not in cols:  # migrate DBs created before these fields existed
            c.execute(f"alter table sessions add column {col} {typ}")
    return c


def history(patient_id: str, n: int = 10) -> list[dict]:
    keys = ["ts", "week", "exercise", "reps", "target", "max_flex", "cap_flex", "valgus", "extension_lag", "pain",
            "action"]
    with db() as c:
        rows = c.execute(f"select {','.join(keys)} from sessions "
                         "where patient_id=? order by ts desc limit ?", (patient_id, n)).fetchall()
    return [dict(zip(keys, x)) for x in rows]


def clinician_report(r: Report, hist: list[dict]) -> str:
    pains = ", ".join(str(h["pain"]) for h in reversed(hist[:5])) or "n/a"
    return (f"Patient {r.patient_id}, week {r.week}, {r.exercise}. "
            f"This session: {r.completed_reps}/{r.target_reps} reps, max flexion {r.max_flexion_deg:.0f} deg "
            f"(limit {r.cap_flexion_deg:.0f}), valgus events {r.knee_valgus_events}, "
            f"extension-lag events {r.extension_lag_events}, "
            f"over-limit {r.over_limit_events}, pain {r.pain_score}/10. Previous pain scores: {pains}. "
            + (f"Patient note: {r.last_answer!r}. " if r.last_answer else "")
            + "Prototype output, not medical advice.")


class Run:
    """One agent run: holds the tools, the log, and whatever the agent proposed."""

    def __init__(self, r: Report, rules: dict):
        self.r, self.rules = r, rules
        self.log: list[dict] = []
        self.prop: dict = {}
        self.question = ""
        self.report = ""
        self.add("perceive", f"reps {r.completed_reps}/{r.target_reps}, flexion {r.max_flexion_deg:.0f}/"
                 f"{r.cap_flexion_deg:.0f}, valgus {r.knee_valgus_events}, ext-lag {r.extension_lag_events}, "
                 f"over {r.over_limit_events}, pain {r.pain_score}")
        if r.last_answer:
            self.add("memory", f"patient answered last follow-up: {r.last_answer!r}")
        self.add("rules", f"baseline {rules['next_session_action']} ({rules['reason']}), "
                 f"flex<={rules['updated_max_flexion']}, reps<={rules['updated_target_reps']}")

    def add(self, kind: str, text: str):
        self.log.append({"kind": kind, "text": text})

    # --- tools (the LLM sees these signatures and docstrings) ---
    def get_history(self, n: int = 5) -> list:
        """Return this patient's last n sessions, newest first (week, reps, target, valgus, pain, action)."""
        n = max(1, min(int(n), 10))
        h = history(self.r.patient_id, n)
        self.add("tool", f"get_history({n}) -> {len(h)} sessions")
        return h

    def get_limits(self) -> dict:
        """Return phase limits, the rule baseline decision, and the allowed exercise whitelist."""
        self.add("tool", "get_limits()")
        return {"phase": phase(self.r.week), "rules_decision": self.rules,
                "exercises": {k: {"muscles": v["muscles"], "allowed": v["min_week"] <= self.r.week}
                              for k, v in EXERCISES.items()}}

    def propose_next_session(self, action: str, max_flexion_deg: int, target_reps: int,
                             exercise: str, reason: str) -> str:
        """Propose the next session. action is progress, downgrade or pause. exercise must be on the whitelist.
        Guardrails may clamp or veto; you may only be as or more conservative than the rule baseline."""
        self.prop = dict(action=action, max_flexion_deg=max_flexion_deg, target_reps=target_reps,
                         exercise=exercise, reason=str(reason)[:200])
        self.add("tool", f"propose_next_session({action}, flex={max_flexion_deg}, reps={target_reps}, "
                 f"{exercise}) because: {self.prop['reason']}")
        return "recorded; guardrails decide the final plan"

    def ask_user(self, question: str) -> str:
        """Ask the patient one short follow-up question (shown after the session). Use only for borderline data."""
        self.question = str(question)[:200]
        self.add("tool", f"ask_user({self.question!r})")
        return "will be shown to the patient"

    def write_clinician_report(self) -> str:
        """Write the rule-based clinician summary of this session."""
        self.report = clinician_report(self.r, history(self.r.patient_id, 5))
        self.add("tool", "write_clinician_report()")
        return self.report


def rule_agent(run: Run):
    """No-key / failure fallback. Same tools and same log, so the demo shape never changes."""
    r, rules = run.r, run.rules
    hist = run.get_history(3)
    run.get_limits()
    act = rules["next_session_action"]
    why = rules["reason"]
    pains = [h["pain"] for h in reversed(hist[:2])] + [r.pain_score]  # oldest -> current
    if act == "progress" and len(pains) == 3 and pains[0] <= pains[1] <= pains[2] and pains[2] >= 3:
        act, why = "downgrade", f"pain trending up {pains}"
    ex = r.exercise
    if act == "progress" and len(hist) >= 2 and all(h["action"] == "progress" for h in hist[:2]):
        nxt = ORDER[(ORDER.index(ex) + 1) % len(ORDER)]
        if EXERCISES[nxt]["min_week"] <= r.week:
            ex, why = nxt, "two progress sessions in a row, rotate exercise"
    flex, reps = base_numbers(r, act)
    run.propose_next_session(act, flex, reps, ex, why)
    if r.pain_score == 3 or r.knee_valgus_events == 2:
        run.ask_user("Did the knee feel unstable or painful during the last reps?")
    run.write_clinician_report()


def llm_agent(run: Run, keyframes: list[str]) -> str:
    from google import genai
    from google.genai import types
    system = (
        "You are KinePilot's planning agent for ACL rehab practice (not a doctor, prototype). "
        "Workflow: call get_history, call get_limits, call propose_next_session exactly once, "
        "call write_clinician_report once, call ask_user only if data is borderline. "
        "Choose exercises only from the whitelist. You may be equal or more conservative than the rule "
        "baseline, never less; guardrails override anything riskier. "
        "Finish with at most 3 short encouraging coaching sentences for the patient.")
    r = run.r
    parts = [f"Session: reps {r.completed_reps}/{r.target_reps}; max flexion {r.max_flexion_deg:.0f} deg "
             f"(limit {r.cap_flexion_deg:.0f}); valgus events {r.knee_valgus_events}; "
             f"extension-lag events {r.extension_lag_events}; over-limit "
             f"{r.over_limit_events}; avg hold {r.avg_hold_sec:.1f}s; pain {r.pain_score}/10; "
             f"week {r.week}; exercise {r.exercise}."
             + (f" Patient's answer to your previous follow-up question: {r.last_answer!r}." if r.last_answer else "")]
    for url in keyframes[:2]:
        if url.startswith("data:image/jpeg;base64,"):
            raw = base64.b64decode(url.split(",", 1)[1])
            if len(raw) < 300_000:
                parts.append(types.Part.from_bytes(data=raw, mime_type="image/jpeg"))
    resp = genai.Client().models.generate_content(
        model=MODEL, contents=parts,
        config=types.GenerateContentConfig(
            system_instruction=system,
            tools=[run.get_history, run.get_limits, run.propose_next_session, run.ask_user,
                   run.write_clinician_report],
            http_options=types.HttpOptions(timeout=20000)))
    return (resp.text or "").strip()


def run_agent(r: Report) -> tuple[Run, str, str]:
    rules = decide(r)
    run, mode, coaching = Run(r, rules), "rules", ""
    if os.environ.get("GEMINI_API_KEY") and rules["next_session_action"] != "pause":
        try:
            coaching = llm_agent(run, r.error_keyframes)
            mode = "llm"
        except Exception as e:  # demo must not die on network/key/model errors
            print("gemini agent failed:", repr(e), file=sys.stderr)  # stderr: stdout is the MCP stdio channel
            run = Run(r, rules)
    if mode == "rules":
        rule_agent(run)
    elif not run.prop:
        run.add("agent", "no proposal made -> rules apply")
    return run, mode, coaching


async def reminder_loop():
    while True:
        try:
            await asyncio.to_thread(reminder_tick)
        except Exception as e:  # a bad tick must not stop future reminders
            print("reminder tick failed:", type(e).__name__, file=sys.stderr)
        await asyncio.sleep(60)


@contextlib.asynccontextmanager
async def lifespan(_):
    task = asyncio.create_task(reminder_loop()) if os.environ.get("KINEPILOT_REMINDERS") == "1" else None
    yield
    if task:
        task.cancel()


app = FastAPI(title="KinePilot", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get(
    "CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(","), allow_methods=["*"], allow_headers=["*"])


@app.get("/api/plan")
def get_plan(week: int = 0):
    return phase(max(0, min(week, 52)))


@app.get("/api/next")
def next_plan(patient_id: str = "mock_user_01", week: int = 0):
    """What the patient should load for the next session: the agent's last final plan, re-bounded by week."""
    week = max(0, min(week, 52))
    p = phase(week)
    with db() as c:
        row = c.execute("select ts,final from decisions where patient_id=? order by ts desc limit 1",
                        (patient_id,)).fetchone()
    if not row:
        return dict(source="default", exercise="mini_squat", max_flexion_deg=p["max_flexion_deg"],
                    target_reps=p["target_reps"], action="start", question="")
    f = json.loads(row[1])
    ex = LEGACY.get(f["next_exercise"], f["next_exercise"])
    ex = ex if EXERCISES[ex]["min_week"] <= week else "mini_squat"
    return dict(source="agent", ts=row[0], exercise=ex, action=f["next_session_action"],
                max_flexion_deg=min(f["updated_max_flexion"], p["max_flexion_deg"]),
                target_reps=min(f["updated_target_reps"], MAX_REPS), question=f.get("question", ""))


LABELS = {"correct", "valgus", "too_fast", "too_shallow"}
SAMPLES = ROOT / "data" / "samples.jsonl"  # volunteers' keypoints only, never video; git-ignored


class Sample(BaseModel):
    subject: str = Field(pattern=r"^[A-Za-z0-9_-]{1,20}$")
    label: str
    view: str = "side"
    exercise: str = "mini_squat"
    frames: list[list[float]] = Field(min_length=5, max_length=3000)  # [t_ms, flex, valgus_ratio, hip/knee/ankle x,y]

    @field_validator("label")
    @classmethod
    def _label(cls, v):
        if v not in LABELS:
            raise ValueError("unknown label")
        return v

    @field_validator("exercise")
    @classmethod
    def _ex(cls, v):
        return canonical(v)


class Samples(BaseModel):
    items: list[Sample] = Field(max_length=100)


def sample_counts() -> dict:
    counts: dict[str, int] = {}
    if SAMPLES.exists():
        for line in SAMPLES.read_text(encoding="utf-8").splitlines():
            d = json.loads(line)
            k = f"{d['subject']}/{d['label']}"
            counts[k] = counts.get(k, 0) + 1
    return counts


@app.post("/api/samples")
def save_samples(b: Samples):
    SAMPLES.parent.mkdir(exist_ok=True)
    with SAMPLES.open("a", encoding="utf-8") as f:
        for s in b.items:
            f.write(json.dumps({"ts": time.time(), **s.model_dump()}) + "\n")
    return {"saved": len(b.items), "counts": sample_counts()}


@app.get("/api/samples/summary")
def samples_summary():
    return sample_counts()


@app.get("/api/exercises")
def get_exercises():
    return EXERCISES


@app.post("/api/agent/analyze")
def analyze(r: Report):  # sync def -> runs in threadpool, Gemini call does not block the loop
    # the client's week sets the caps, so it may never exceed what the discharge record says today
    rec, claimed = record_week_now(r.patient_id), r.week
    if rec is not None and claimed > rec:
        r = r.model_copy(update={"week": rec})
    rules = decide(r)
    run, mode, coaching = run_agent(r)
    if r.week != claimed:
        run.add("guard", f"CLAMP week {claimed} -> {r.week} (discharge record)")
    final, notes = guard(r, rules, run.prop)
    for n in notes:
        run.add("guard", n)
    run.add("final", f"{final['next_session_action']} -> {final['next_exercise']}, "
            f"flex<={final['updated_max_flexion']}, reps={final['updated_target_reps']}")
    final.update(coaching_feedback=coaching or FALLBACK[final["next_session_action"]],
                 agent_mode=mode, agent_log=run.log, question=run.question, clinician_report=run.report)
    with db() as c:
        c.execute("insert into sessions(ts,patient_id,week,reps,target,max_flex,valgus,over,hold,pain,action,"
                  "exercise,cap_flex,extension_lag) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  (time.time(), r.patient_id, r.week, r.completed_reps, r.target_reps, r.max_flexion_deg,
                   r.knee_valgus_events, r.over_limit_events, r.avg_hold_sec, r.pain_score, final["next_session_action"],
                   r.exercise, r.cap_flexion_deg, r.extension_lag_events))
        c.execute("insert into decisions values(?,?,?,?,?,?,?)",
                  (time.time(), r.patient_id, mode, json.dumps(rules), json.dumps(run.prop),
                   json.dumps({**{k: final[k] for k in ("next_session_action", "updated_max_flexion",
                                                        "updated_target_reps", "next_exercise")},
                               "question": run.question}),
                   json.dumps(run.log)))
    return final


@app.get("/api/history")
def get_history_api(patient_id: str = "mock_user_01"):
    return history(patient_id)


@app.get("/api/decisions")
def decisions(patient_id: str = "mock_user_01"):
    with db() as c:
        rows = c.execute("select ts,mode,rules,proposal,final,log from decisions where patient_id=? "
                         "order by ts desc limit 10", (patient_id,)).fetchall()
    return [dict(ts=t, mode=m, rules=json.loads(a), proposal=json.loads(b), final=json.loads(f),
                 log=json.loads(g)) for t, m, a, b, f, g in rows]


# ---------- onboarding: discharge PDF -> profile + weekly plan (regex extraction; code sets every number) ----------
FOCUS = {"slr": "Zero extension lag (< 15 deg knee bend)", "mini_squat": "Knee over toes, no valgus collapse",
         "seated_flexion": "Slow, controlled bend within the cap"}


def _find(pat: str, text: str, default=""):
    m = re.search(pat, text, re.I | re.M)
    return m.group(1).strip() if m else default


def parse_discharge(text: str, patient_id: str = "mock_user_01", week_hint: int | None = None,
                    source: str = "") -> dict:
    """Discharge-summary text -> PatientProfile. Caps and reps come from PHASES only, never from the document."""
    week = week_hint if week_hint is not None else int(
        _find(r"post[- ]?op(?:erative)?\s*week\s*[:#]?\s*(\d{1,2})", text)
        or _find(r"(\d{1,2})\s*weeks?\s*post[- ]?op", text) or 0)
    week = max(0, min(week, 52))
    side = _find(r"(?:surgical\s*)?side\s*:\s*(left|right|L|R)\b", text) or _find(r"\b(left|right)\s+ACL", text)
    precautions = [m.strip() for m in re.findall(r"^\s*[-*•]\s*(.+)$", text, re.M)][:6]
    p = phase(week)
    plan = [dict(exercise=ex, target_reps=p["target_reps"],
                 max_angle_deg=slr_cap(week) if ex == "slr" else p["max_flexion_deg"],
                 sets=2, frequency="Daily", focus=FOCUS[ex])
            for ex, spec in EXERCISES.items() if spec["min_week"] <= week]
    return dict(patient_id=patient_id,
                patient_name=_find(r"patient(?:\s*name)?\s*:\s*(.+)", text, "Unknown (Simulated)")[:60],
                post_op_week=week, graft_type=_find(r"graft(?:\s*type)?\s*:\s*(.+)", text, "Not stated")[:80],
                surgical_side="R" if side[:1].upper() == "R" else "L",
                max_flexion_deg=p["max_flexion_deg"], max_slr_deg=slr_cap(week),
                contraindications=precautions + [f"Knee flexion capped at {p['max_flexion_deg']} deg this phase",
                                                 "Stop progression if pain >= 6/10"],
                clinician_notes="Simulated discharge summary only. Not medical advice.",
                weekly_plan=plan, source_document=source)


def save_profile(profile: dict):
    with db() as c:
        c.execute("insert or replace into profiles values(?,?,?)",
                  (profile["patient_id"], time.time(), json.dumps(profile)))


def load_profile(patient_id: str) -> dict | None:
    with db() as c:
        row = c.execute("select profile from profiles where patient_id=?", (patient_id,)).fetchone()
    return json.loads(row[0]) if row else None


def record_week_now(patient_id: str) -> int | None:
    """Week from the discharge record, advanced by full weeks since onboarding. None without a record."""
    with db() as c:
        row = c.execute("select ts, profile from profiles where patient_id=?", (patient_id,)).fetchone()
    if not row:
        return None
    w = json.loads(row[1]).get("post_op_week", 0) + int(max(0.0, time.time() - row[0]) // (7 * 86400))
    return max(0, min(int(w), 52))


def patient_week(patient_id: str, fallback: int | None = None) -> int:
    """Post-op week from the server-side record; else the client's week; else 0 (strictest caps)."""
    w = record_week_now(patient_id)
    w = w if w is not None else fallback if fallback is not None else 0
    return max(0, min(int(w), 52))


@app.post("/api/onboarding")
async def onboarding(file: UploadFile = File(...), post_op_week_hint: str | None = Form(None),
                     patient_id: str = Form("mock_user_01", max_length=40)):
    from pypdf import PdfReader
    raw = await file.read(5_000_001)
    if len(raw) > 5_000_000 or not raw.startswith(b"%PDF"):
        raise HTTPException(400, "upload a PDF under 5 MB")
    try:
        text = "\n".join(pg.extract_text() or "" for pg in PdfReader(io.BytesIO(raw)).pages[:10])
    except Exception as e:
        raise HTTPException(400, f"unreadable PDF: {e}")
    hint = int(post_op_week_hint) if (post_op_week_hint or "").strip().isdigit() else None
    profile = parse_discharge(text, patient_id, hint, (file.filename or "")[:100])
    save_profile(profile)
    return profile


# ---------- streak + dashboard ----------
def session_days(patient_id: str) -> set[dt.date]:
    with db() as c:
        return {dt.date.fromtimestamp(t) for (t,) in
                c.execute("select ts from sessions where patient_id=?", (patient_id,))}


def streak(patient_id: str, today: dt.date | None = None) -> tuple[int, list[dict]]:
    """Consecutive active days ending today (or yesterday, so the streak is 'at risk', not lost) + last 7 days."""
    today, days = today or dt.date.today(), session_days(patient_id)
    d = today if today in days else today - dt.timedelta(days=1)
    n = 0
    while d in days:
        n, d = n + 1, d - dt.timedelta(days=1)
    cal = [dict(label=x.strftime("%a"), dateIso=x.isoformat(), completed=x in days, isToday=x == today)
           for x in (today - dt.timedelta(days=i) for i in range(6, -1, -1))]
    return n, cal


@app.get("/api/dashboard")
def dashboard(patient_id: str = "mock_user_01"):
    profile = load_profile(patient_id)
    if not profile:  # frontend then composes /api/next + /api/history + /api/decisions with its local profile
        raise HTTPException(404, "no onboarding profile yet")
    n, cal = streak(patient_id)
    return dict(profile=profile, nextPlan=next_plan(patient_id, profile["post_op_week"]),
                history=list(reversed(history(patient_id))), decisions=decisions(patient_id),
                streakDays=n, weeklyGoalDays=5, streakCalendar=cal)


# ---------- nudge: Duolingo-style reminder via Telegram / SMTP, preview when not configured ----------
class Nudge(BaseModel):
    patient_id: str = Field("mock_user_01", max_length=40)
    channel: str = Field("telegram", pattern="^(telegram|email)$")


def nudge_message(patient_id: str) -> str:
    profile = load_profile(patient_id) or {}
    name = (profile.get("patient_name") or "there").split(" (")[0]
    n, _ = streak(patient_id)
    plan = next_plan(patient_id, patient_week(patient_id))
    if plan["action"] == "pause":
        return f"Hi {name}, your last session was paused for safety. Rest today and check in with your clinician."
    risk = f"Your {n}-day ACL rehab streak is at risk! " if n else "Let's start your ACL rehab streak today! "
    return (f"Hi {name}! {risk}Complete a gentle {plan['exercise'].replace('_', ' ')} session "
            f"(<= {plan['max_flexion_deg']} deg cap, {plan['target_reps']} reps) today.")


def send_nudge(patient_id: str, channel: str, msg: str | None = None) -> dict:
    """Send for real when the channel's env vars are set; otherwise return a preview (channel=mock_preview)."""
    msg, env = msg or nudge_message(patient_id), os.environ.get
    now = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
    if channel == "telegram" and env("TELEGRAM_BOT_TOKEN") and env("TELEGRAM_CHAT_ID"):
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{env('TELEGRAM_BOT_TOKEN')}/sendMessage",
            data=json.dumps({"chat_id": env("TELEGRAM_CHAT_ID"), "text": msg}).encode(),
            headers={"Content-Type": "application/json"})
        urllib.request.urlopen(req, timeout=10).read()
        return dict(ok=True, channel="telegram", recipient=env("TELEGRAM_CHAT_ID"), message=msg, sent_at=now)
    if channel == "email" and env("SMTP_HOST") and env("NUDGE_EMAIL_TO"):
        m = EmailMessage()
        m["Subject"], m["To"] = "KinePilot: your rehab streak", env("NUDGE_EMAIL_TO")
        m["From"] = env("SMTP_FROM") or env("SMTP_USER") or "kinepilot@localhost"
        m.set_content(msg)
        with smtplib.SMTP(env("SMTP_HOST"), int(env("SMTP_PORT") or 587), timeout=10) as s:
            s.starttls()
            if env("SMTP_USER"):
                s.login(env("SMTP_USER"), env("SMTP_PASS") or "")
            s.send_message(m)
        return dict(ok=True, channel="email", recipient=env("NUDGE_EMAIL_TO"), message=msg, sent_at=now)
    return dict(ok=True, channel="mock_preview", recipient=f"({channel} not configured)", message=msg, sent_at=now)


@app.post("/api/nudge/demo")
def nudge_demo(b: Nudge):
    try:
        return send_nudge(b.patient_id, b.channel)
    except Exception as e:  # network/credential failure must not crash the demo; never echo the token
        raise HTTPException(502, f"{b.channel} send failed: {type(e).__name__}")


# ---------- anti-procrastination: fixed daily slot, excuse handling, night-before brief, adherence ----------
# A fixed time anchored to a daily habit ("after dinner, 19:00") is an implementation intention: the strongest
# simple lever on follow-through. Pain is never treated as an excuse to beat: it always routes to rest.
GRACE_MIN, BRIEF_HOUR = 30, 21  # minutes after the slot before 'overdue'; hour the night-before brief goes out


def session_minutes(reps: int, sets: int = 2) -> int:
    # 2 min warm-up + ~5 s per rep (rounded up) + 1 min rest between sets
    return 0 if reps <= 0 else 2 + -(-sets * reps * 5 // 60) + (sets - 1)


class Schedule(BaseModel):
    patient_id: str = Field("mock_user_01", max_length=40)
    slot: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")  # local time HH:MM
    anchor: str = Field("", max_length=40)  # habit it follows, e.g. "after dinner"
    channel: str = Field("telegram", pattern="^(telegram|email)$")


def save_schedule(s: Schedule) -> dict:
    with db() as c:
        c.execute("insert or replace into schedules values(?,?,?,?,?)",
                  (s.patient_id, s.slot, s.anchor, s.channel, time.time()))
    return today_status(s.patient_id)


def load_schedule(patient_id: str) -> dict | None:
    with db() as c:
        row = c.execute("select slot,anchor,channel from schedules where patient_id=?", (patient_id,)).fetchone()
    return dict(zip(("slot", "anchor", "channel"), row)) if row else None


def today_status(patient_id: str, now: dt.datetime | None = None, week: int | None = None) -> dict:
    """status: rest (agent paused training) | unscheduled | done | upcoming | due | overdue."""
    now = now or dt.datetime.now()
    plan, sch = next_plan(patient_id, patient_week(patient_id, week)), load_schedule(patient_id)
    out = dict(patient_id=patient_id, schedule=sch, plan=plan, minutes=session_minutes(plan["target_reps"]),
               minutes_to_slot=None, done_today=now.date() in session_days(patient_id))
    if plan["action"] == "pause":
        return dict(out, status="rest", minutes=0)
    if out["done_today"]:
        return dict(out, status="done")
    if not sch:
        return dict(out, status="unscheduled")
    h, m = map(int, sch["slot"].split(":"))
    delta = int((dt.datetime.combine(now.date(), dt.time(h, m)) - now).total_seconds() // 60)
    status = "upcoming" if delta > 0 else "due" if delta > -GRACE_MIN else "overdue"
    return dict(out, status=status, minutes_to_slot=delta)


class Excuse(BaseModel):
    patient_id: str = Field("mock_user_01", max_length=40)
    kind: str = Field(pattern="^(no_time|tired|forgot|pain)$")
    pain_score: int | None = Field(None, ge=0, le=10)
    week: int | None = Field(None, ge=0, le=52)  # client's week, used only when there is no server-side profile


def handle_excuse(patient_id: str, kind: str, pain_score: int | None = None,
                  now: dt.datetime | None = None, week: int | None = None) -> dict:
    """Turn 'not today' into the smallest safe action. Never pushes through pain, never raises the plan."""
    st = today_status(patient_id, now, week)
    plan = st["plan"]
    with db() as c:
        c.execute("insert into excuses values(?,?,?,?)", (time.time(), patient_id, kind, pain_score))
    if kind == "pain" or st["status"] == "rest":
        alert = (pain_score or 0) >= 6 or st["status"] == "rest"
        msg = ("No training today. Rest, ice and elevate; contact your clinician if pain does not settle."
               if alert else "Don't train through pain. Rest today; if it is still there tomorrow, tell your "
                             "clinician. I've logged it for them.")
        return dict(action="rest", safety_alert=alert, message=msg, plan=None)
    if kind == "forgot":
        return dict(action="start_now", safety_alert=False, plan=dict(plan, sets=2), minutes=st["minutes"],
                    message=f"No problem. Start now: {plan['target_reps']} reps x 2 sets, knee <= "
                            f"{plan['max_flexion_deg']} deg, about {st['minutes']} min.")
    reps = min(plan["target_reps"], max(3, plan["target_reps"] // 2))  # mini session: 1 set, half reps
    mins = session_minutes(reps, 1)
    return dict(action="mini", safety_alert=False, minutes=mins, plan=dict(plan, sets=1, target_reps=reps),
                message=f"Just {mins} minutes: 1 set of {reps} {plan['exercise'].replace('_', ' ')}, knee <= "
                        f"{plan['max_flexion_deg']} deg. Small counts, and it keeps your streak alive.")


def night_brief(patient_id: str) -> str:
    """Tomorrow's commitment: when, what, how far, how long."""
    plan, sch = next_plan(patient_id, patient_week(patient_id)), load_schedule(patient_id)
    if plan["action"] == "pause":
        return "Tomorrow is a rest day: training is paused for safety. Check in with your clinician."
    when = f"at {sch['slot']}" + (f" ({sch['anchor']})" if sch["anchor"] else "") if sch else "(no time set yet)"
    return (f"Tomorrow {when}: {plan['exercise'].replace('_', ' ')}, {plan['target_reps']} reps x 2 sets, "
            f"knee <= {plan['max_flexion_deg']} deg, about {session_minutes(plan['target_reps'])} min. "
            "Lay out your mat tonight so starting takes 10 seconds.")


def adherence(patient_id: str, days: int = 14, today: dt.date | None = None) -> dict:
    """Active days, on-time days (session within 90 min of the slot), and which excuses come up, by weekday."""
    today = today or dt.date.today()
    start = today - dt.timedelta(days=days - 1)
    since = time.mktime(start.timetuple())
    sch = load_schedule(patient_id)
    with db() as c:
        ts = [t for (t,) in c.execute("select ts from sessions where patient_id=? and ts>=?", (patient_id, since))]
        exc = c.execute("select ts,kind from excuses where patient_id=? and ts>=?", (patient_id, since)).fetchall()
    active = {dt.date.fromtimestamp(t) for t in ts}
    on_time = set()
    if sch:  # shortcut: judged against the current slot; store slot per day if patients change it often
        h, m = map(int, sch["slot"].split(":"))
        for t in ts:
            d = dt.datetime.fromtimestamp(t)
            if abs((d - dt.datetime.combine(d.date(), dt.time(h, m))).total_seconds()) <= 90 * 60:
                on_time.add(d.date())
    kinds: dict[str, int] = {}
    weekdays: dict[str, int] = {}
    for t, k in exc:
        kinds[k] = kinds.get(k, 0) + 1
        wd = dt.date.fromtimestamp(t).strftime("%a")
        weekdays[wd] = weekdays.get(wd, 0) + 1
    return dict(patient_id=patient_id, window_days=days, active_days=len(active), on_time_days=len(on_time),
                adherence_pct=round(100 * len(active) / days), excuses=kinds, excuse_weekdays=weekdays,
                slot=sch["slot"] if sch else None)


def at_risk(days: int = 7) -> list[dict]:
    """Every known patient with the reasons they need attention, most flags first. Clinician triage view."""
    with db() as c:
        ids = {r[0] for q in ("select patient_id from profiles", "select patient_id from schedules",
                              "select distinct patient_id from sessions", "select distinct patient_id from excuses")
               for r in c.execute(q)}
    out = []
    for pid in sorted(ids):
        flags, hist = [], history(pid, 3)
        st = today_status(pid)
        if st["status"] == "rest":
            flags.append("training paused by guardrail")
        pains = [h["pain"] for h in reversed(hist)]
        if len(pains) == 3 and pains[0] <= pains[1] <= pains[2] and pains[2] >= 3:
            flags.append(f"pain rising {pains}")
        if st["status"] == "overdue":
            flags.append("today's session overdue")
        if not hist or time.time() - hist[0]["ts"] > 2 * 86400:
            flags.append("no session in 2+ days")
        a = adherence(pid, days)
        # a pain report is a safety signal, never an "excuse": flag it on its own, at the first one
        pain_reports = a["excuses"].get("pain", 0)
        if pain_reports:
            flags.append(f"reported pain instead of training {pain_reports}x in {days} days")
        skips = {k: v for k, v in a["excuses"].items() if k != "pain"}
        if sum(skips.values()) >= 3:
            kinds = ", ".join(f"{k.replace('_', ' ')} x{v}" for k, v in sorted(skips.items(), key=lambda x: -x[1]))
            flags.append(f"{sum(skips.values())} excuses in {days} days ({kinds})")
        if flags:
            name = (load_profile(pid) or {}).get("patient_name", pid)
            out.append(dict(patient_id=pid, patient_name=name, flags=flags, adherence_pct=a["adherence_pct"],
                            status=st["status"]))
    return sorted(out, key=lambda x: -len(x["flags"]))


def reminder_tick(now: dt.datetime | None = None) -> list[str]:
    """One pass: night-before brief after BRIEF_HOUR, overdue nudge after slot+GRACE. Each at most once a day."""
    now, sent = now or dt.datetime.now(), []
    with db() as c:
        rows = c.execute("select patient_id, channel from schedules").fetchall()
    for pid, channel in rows:
        due = []
        if now.hour >= BRIEF_HOUR:
            due.append(("brief", night_brief(pid)))
        if today_status(pid, now)["status"] == "overdue":
            due.append(("overdue", None))
        for kind, msg in due:
            with db() as c:  # claim first so a crash or a second worker never double-sends
                if c.execute("insert or ignore into reminders values(?,?,?)",
                             (pid, now.date().isoformat(), kind)).rowcount == 0:
                    continue
            try:
                send_nudge(pid, channel, msg)
                sent.append(f"{pid}:{kind}")
            except Exception as e:
                print(f"reminder {pid}:{kind} failed: {type(e).__name__}", file=sys.stderr)
    return sent


@app.post("/api/schedule")
def set_schedule(s: Schedule):
    return save_schedule(s)


@app.get("/api/schedule/today")
def schedule_today(patient_id: str = "mock_user_01", week: int | None = None):
    return today_status(patient_id, week=week)


@app.post("/api/excuse")
def excuse(b: Excuse):
    return handle_excuse(b.patient_id, b.kind, b.pain_score, week=b.week)


@app.get("/api/adherence")
def adherence_api(patient_id: str = "mock_user_01", days: int = 14):
    return adherence(patient_id, max(1, min(days, 90)))


@app.get("/api/triage")
def triage(days: int = 7):
    """Clinician view: same data as the MCP at_risk_patients tool."""
    return {"days": max(1, min(days, 30)), "patients": at_risk(max(1, min(days, 30)))}


@app.get("/api/brief")
def brief(patient_id: str = "mock_user_01"):
    return {"patient_id": patient_id, "message": night_brief(patient_id)}


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
