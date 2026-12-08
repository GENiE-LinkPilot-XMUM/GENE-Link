"""KinePilot backend: phase table + exercise whitelist + planning agent (Gemini tool-calling, rule fallback)
+ deterministic guardrails that always have the last word.
Run: python server.py  ->  http://localhost:8000
"""
import base64
import json
import os
import sqlite3
import time
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

ROOT = Path(__file__).parent
DB = ROOT / "kinepilot.db"
MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")  # unverified: check it is still served

# MOCK phase table (demo only, not clinical). weeks_max -> (max_flexion_deg, default_reps)
PHASES = [(2, 30, 8), (4, 45, 10), (6, 60, 10), (8, 75, 12), (99, 90, 12)]
MIN_FLEXION, MAX_REPS = 20, 20

# Exercise whitelist: the agent may only choose from here. MOCK values; muscles/min_week/source must be
# checked against public guidelines before any real use (source is a placeholder on purpose).
EXERCISES = {
    "heel_slide": {"min_week": 0, "muscles": ["hamstrings"], "source": "TODO cite public guideline"},
    "mini_squat": {"min_week": 0, "muscles": ["quadriceps", "gluteus maximus", "hamstrings"],
                   "source": "TODO cite public guideline"},
    "sit_to_stand": {"min_week": 4, "muscles": ["quadriceps", "gluteus maximus"],
                     "source": "TODO cite public guideline"},
}
ORDER = list(EXERCISES)
RANK = {"progress": 0, "downgrade": 1, "pause": 2}  # higher = more conservative


def phase(week: int) -> dict:
    for wmax, flex, reps in PHASES:
        if week <= wmax:
            return {"max_flexion_deg": flex, "target_reps": reps}
    raise ValueError(week)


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
    avg_hold_sec: float = Field(ge=0, le=600)
    pain_score: int = Field(ge=0, le=10)
    error_keyframes: list[str] = []
    last_answer: str = Field("", max_length=200)  # patient's answer to the agent's previous follow-up question

    @field_validator("exercise")
    @classmethod
    def _known(cls, v):
        if v not in EXERCISES:
            raise ValueError("exercise not in whitelist")
        return v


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
    elif r.knee_valgus_events >= 3 or r.completed_reps / r.target_reps < 0.7 or r.pain_score >= 4:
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
    return c


def history(patient_id: str, n: int = 10) -> list[dict]:
    with db() as c:
        rows = c.execute("select ts,week,reps,target,max_flex,valgus,pain,action from sessions "
                         "where patient_id=? order by ts desc limit ?", (patient_id, n)).fetchall()
    keys = ["ts", "week", "reps", "target", "max_flex", "valgus", "pain", "action"]
    return [dict(zip(keys, x)) for x in rows]


def clinician_report(r: Report, hist: list[dict]) -> str:
    pains = ", ".join(str(h["pain"]) for h in reversed(hist[:5])) or "n/a"
    return (f"Patient {r.patient_id}, week {r.week}, {r.exercise}. "
            f"This session: {r.completed_reps}/{r.target_reps} reps, max flexion {r.max_flexion_deg:.0f} deg "
            f"(limit {r.cap_flexion_deg:.0f}), valgus events {r.knee_valgus_events}, "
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
                 f"{r.cap_flexion_deg:.0f}, valgus {r.knee_valgus_events}, over {r.over_limit_events}, pain {r.pain_score}")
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
             f"(limit {r.cap_flexion_deg:.0f}); valgus events {r.knee_valgus_events}; over-limit "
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
            print("gemini agent failed:", repr(e))
            run = Run(r, rules)
    if mode == "rules":
        rule_agent(run)
    elif not run.prop:
        run.add("agent", "no proposal made -> rules apply")
    return run, mode, coaching


app = FastAPI(title="KinePilot")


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
    ex = f["next_exercise"] if EXERCISES[f["next_exercise"]]["min_week"] <= week else "mini_squat"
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
        if v not in EXERCISES:
            raise ValueError("exercise not in whitelist")
        return v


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
    rules = decide(r)
    run, mode, coaching = run_agent(r)
    final, notes = guard(r, rules, run.prop)
    for n in notes:
        run.add("guard", n)
    run.add("final", f"{final['next_session_action']} -> {final['next_exercise']}, "
            f"flex<={final['updated_max_flexion']}, reps={final['updated_target_reps']}")
    final.update(coaching_feedback=coaching or FALLBACK[final["next_session_action"]],
                 agent_mode=mode, agent_log=run.log, question=run.question, clinician_report=run.report)
    with db() as c:
        c.execute("insert into sessions values(?,?,?,?,?,?,?,?,?,?,?)",
                  (time.time(), r.patient_id, r.week, r.completed_reps, r.target_reps, r.max_flexion_deg,
                   r.knee_valgus_events, r.over_limit_events, r.avg_hold_sec, r.pain_score, final["next_session_action"]))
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


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
