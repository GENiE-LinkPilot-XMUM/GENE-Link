"""KinePilot backend.

Layer 1  phase table + exercise whitelist                (deterministic)
Layer 2  planning agent (Gemini tool-calling)            (advisory, may only be more conservative)
Layer 3  guardrails that always have the last word       (deterministic, clamps every number)

Also: discharge-summary parser (/api/onboarding), reference-rep templates (/api/reference),
and the adherence nudge demo (/api/nudge/demo).

Run: python server.py  ->  http://localhost:8000
"""
import base64
import io
import json
import os
import re
import sqlite3
import time
import urllib.parse
import urllib.request
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

ROOT = Path(__file__).parent
DB = ROOT / "kinepilot.db"
MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")

# Post-op phase table (prototype values, demo only - not clinical). week_max -> (flexion cap, SLR cap, reps)
PHASES = [(2, 30, 35, 8), (4, 45, 45, 10), (6, 60, 55, 10), (8, 75, 60, 12), (99, 90, 70, 12)]
PHASE_LABELS = {
    2: "Phase 1 - Early Protection (weeks 0-2)",
    4: "Phase 2 - Controlled ROM (weeks 3-4)",
    6: "Phase 3 - Neuromuscular control (weeks 5-6)",
    8: "Phase 4 - Progressive loading (weeks 7-8)",
    99: "Phase 5 - Functional strength (week 9+)",
}
MIN_FLEXION, MAX_REPS = 20, 20

CITATION = "van Melick et al., BJSM 2016 (ACL rehabilitation evidence-based update) - prototype thresholds, verify with clinician"

# Exercise whitelist. Canonical ids are the modern ones; legacy ids are accepted at the API boundary.
EXERCISES = {
    "slr": {"min_week": 0, "view": "side", "legacy": "heel_slide",
            "muscles": ["quadriceps", "hip flexors"], "source": CITATION},
    "mini_squat": {"min_week": 0, "view": "front", "legacy": "mini_squat",
                   "muscles": ["quadriceps", "gluteus maximus", "hamstrings"], "source": CITATION},
    "seated_flexion": {"min_week": 2, "view": "side", "legacy": "sit_to_stand",
                       "muscles": ["hamstrings", "quadriceps"], "source": CITATION},
}
LEGACY = {v["legacy"]: k for k, v in EXERCISES.items()}
ORDER = list(EXERCISES)
RANK = {"progress": 0, "downgrade": 1, "pause": 2}  # higher = more conservative


def norm_exercise(raw: str | None) -> str | None:
    """Accept both modern and legacy exercise ids."""
    if not raw:
        return None
    return LEGACY.get(raw, raw)


def phase(week: int) -> dict:
    w = max(0, min(int(week), 52))
    for wmax, flex, slr, reps in PHASES:
        if w <= wmax:
            return {"week": w, "max_flexion_deg": flex, "max_slr_deg": slr, "target_reps": reps,
                    "phase_label": PHASE_LABELS[wmax]}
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
    extension_lag_events: int = Field(0, ge=0, le=1000)
    avg_hold_sec: float = Field(ge=0, le=600)
    pain_score: int = Field(ge=0, le=10)
    # Reference-template flow score (frontend-computed, 0-100). None = no reference recorded.
    template_score: float | None = Field(None, ge=0, le=100)
    template_worst_phase_pct: float | None = Field(None, ge=0, le=100)
    template_delta_deg: float | None = Field(None, ge=-180, le=180)
    template_reps: int = Field(0, ge=0, le=100)
    error_keyframes: list[str] = []
    last_answer: str = Field("", max_length=200)

    @field_validator("exercise")
    @classmethod
    def _known(cls, v):
        v = norm_exercise(v) or v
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
    elif r.knee_valgus_events >= 3 or r.extension_lag_events >= 3:
        act, reason = "downgrade", "extension_lag>=3" if r.extension_lag_events >= 3 else "knee_valgus>=3"
    elif r.completed_reps / r.target_reps < 0.7 or r.pain_score >= 4:
        act, reason = "downgrade", "quality"
    elif r.template_score is not None and r.template_reps > 0 and r.template_score < 60:
        # Movement pattern drifted away from the recorded reference rep.
        act, reason = "downgrade", "template_match<60"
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
    proposed_ex = norm_exercise(prop.get("exercise"))
    ex = proposed_ex or r.exercise
    if proposed_ex and proposed_ex != prop.get("exercise"):
        notes.append(f"NORMALIZE exercise {prop.get('exercise')!r} -> {proposed_ex!r}")
    if ex not in EXERCISES or EXERCISES[ex]["min_week"] > r.week or act == "pause":
        if proposed_ex and ex != r.exercise:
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
    c.execute("create table if not exists templates(id integer primary key autoincrement, ts real, "
              "exercise text, view text, label text, points text, peak real, duration_sec real)")
    return c


def history(patient_id: str, n: int = 10) -> list[dict]:
    with db() as c:
        rows = c.execute("select ts,week,reps,target,max_flex,valgus,pain,action from sessions "
                         "where patient_id=? order by ts desc limit ?", (patient_id, n)).fetchall()
    keys = ["ts", "week", "reps", "target", "max_flex", "valgus", "pain", "action"]
    return [dict(zip(keys, x)) for x in rows]


def clinician_report(r: Report, hist: list[dict]) -> str:
    pains = ", ".join(str(h["pain"]) for h in reversed(hist[:5])) or "n/a"
    flow = ""
    if r.template_score is not None and r.template_reps:
        worst = ""
        if r.template_worst_phase_pct is not None:
            worst = f", worst near {r.template_worst_phase_pct:.0f}% of the rep ({r.template_delta_deg:+.0f} deg vs reference)"
        flow = f" Reference-match score {r.template_score:.0f}/100 over {r.template_reps} reps{worst}."
    return (f"Patient {r.patient_id}, week {r.week}, {r.exercise}. "
            f"This session: {r.completed_reps}/{r.target_reps} reps, max flexion {r.max_flexion_deg:.0f} deg "
            f"(limit {r.cap_flexion_deg:.0f}), valgus events {r.knee_valgus_events}, "
            f"over-limit {r.over_limit_events}, extension-lag {r.extension_lag_events}, "
            f"pain {r.pain_score}/10. Previous pain scores: {pains}." + flow + " "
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
                 f"{r.cap_flexion_deg:.0f}, valgus {r.knee_valgus_events}, lag {r.extension_lag_events}, "
                 f"over {r.over_limit_events}, pain {r.pain_score}")
        if r.template_score is not None and r.template_reps:
            self.add("perceive", f"reference match {r.template_score:.0f}/100 over {r.template_reps} reps "
                     f"(worst {r.template_worst_phase_pct or 0:.0f}% of rep, {r.template_delta_deg or 0:+.0f} deg)")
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

    def get_reference(self) -> dict:
        """Return the recorded reference-rep template for this exercise, if any (normalised angle curve)."""
        t = get_template(self.r.exercise)
        self.add("tool", f"get_reference({self.r.exercise}) -> " + ("found" if t else "none"))
        return t or {}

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
    run.get_reference()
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
        "Workflow: call get_history, call get_limits, call get_reference, call propose_next_session exactly once, "
        "call write_clinician_report once, call ask_user only if data is borderline. "
        "Choose exercises only from the whitelist. You may be equal or more conservative than the rule "
        "baseline, never less; guardrails override anything riskier. "
        "If a reference template and a match score exist, use the deviation to name the phase of the rep "
        "that drifted (e.g. 'you sink 15 degrees deeper than your reference mid-rep'). "
        "Finish with at most 3 short encouraging coaching sentences for the patient.")
    r = run.r
    parts = [f"Session: reps {r.completed_reps}/{r.target_reps}; max flexion {r.max_flexion_deg:.0f} deg "
             f"(limit {r.cap_flexion_deg:.0f}); valgus events {r.knee_valgus_events}; extension-lag "
             f"{r.extension_lag_events}; over-limit {r.over_limit_events}; avg hold {r.avg_hold_sec:.1f}s; "
             f"pain {r.pain_score}/10; week {r.week}; exercise {r.exercise}."
             + (f" Reference-match score {r.template_score:.0f}/100 over {r.template_reps} reps, worst near "
                f"{r.template_worst_phase_pct or 0:.0f}% of the rep at {r.template_delta_deg or 0:+.0f} deg."
                if r.template_score is not None and r.template_reps else "")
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
            tools=[run.get_history, run.get_limits, run.get_reference, run.propose_next_session,
                   run.ask_user, run.write_clinician_report],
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
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/api/plan")
def get_plan(week: int = 0):
    return phase(week)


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
    ex = f.get("next_exercise") or "mini_squat"
    if ex not in EXERCISES or EXERCISES[ex]["min_week"] > week:
        ex = "mini_squat"
    return dict(source="agent", ts=row[0], exercise=ex, action=f["next_session_action"],
                max_flexion_deg=min(f["updated_max_flexion"], p["max_flexion_deg"]),
                target_reps=min(f["updated_target_reps"], MAX_REPS), question=f.get("question", ""))


# ---------------------------------------------------------------------------------------------
# Discharge-summary onboarding: LLM extraction -> regex fallback -> phase clamps (same guard idea)
# ---------------------------------------------------------------------------------------------

WEEK_RE = re.compile(r"(?:post[\s-]*op(?:erative)?\s*)?week\s*[:#-]?\s*(\d{1,2})", re.I)
FLEX_RE = re.compile(r"(?:flexion|rom)\D{0,20}?(\d{1,3})\s*(?:deg|degree|°)", re.I)
SIDE_RE = re.compile(r"\b(left|right)\b", re.I)
GRAFT_RE = re.compile(r"(hamstring|patellar|btb|quadriceps|allograft|peroneus)", re.I)
NAME_RE = re.compile(r"(?:patient\s*name|name)\s*[:#]\s*([A-Za-z][A-Za-z .'-]{2,40})", re.I)
CONSTRAINT_RE = re.compile(r"\b(avoid|do not|stop|restrict|limit|capped|no deep|no pivot|no running|no open)\b", re.I)


def pdf_text(raw: bytes) -> str:
    """Extract text from an uploaded PDF. Never raises; returns '' when unreadable."""
    try:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(raw))
        return "\n".join((p.extract_text() or "") for p in reader.pages[:10])
    except Exception as e:
        if os.environ.get("KINEPILOT_DEBUG"):
            print("pdf extract failed:", repr(e))
        try:
            return raw.decode("utf-8", "ignore")
        except Exception:
            return ""


def regex_extract(text: str) -> dict:
    week = WEEK_RE.search(text)
    flex = FLEX_RE.search(text)
    side = SIDE_RE.search(text)
    graft = GRAFT_RE.search(text)
    name = NAME_RE.search(text)
    return {
        "post_op_week": int(week.group(1)) if week else None,
        "max_flexion_deg": int(flex.group(1)) if flex else None,
        "surgical_side": "L" if side and side.group(1).lower() == "left" else ("R" if side else None),
        "graft_type": (graft.group(1).title() + " graft") if graft else None,
        "patient_name": name.group(1).strip() if name else None,
        "contraindications": [ln.strip(" -•\t") for ln in text.splitlines()
                              if CONSTRAINT_RE.search(ln) and 8 < len(ln.strip()) < 160
                              and not ln.strip().isupper()][:6],
    }


def llm_extract(text: str) -> dict:
    """Ask Gemini for a strict JSON extraction. Returns {} on any failure (caller falls back)."""
    from google import genai
    from google.genai import types
    system = ("Extract structured post-operative ACL rehabilitation constraints from the discharge summary. "
              "Reply with JSON only. Use null when a field is not stated. Never invent a value.")
    prompt = (text[:6000] + "\n\nReturn JSON with keys: patient_name, post_op_week (int), surgical_side "
              "('L' or 'R'), graft_type (str), max_flexion_deg (int), contraindications (array of short strings).")
    resp = genai.Client().models.generate_content(
        model=MODEL, contents=[prompt],
        config=types.GenerateContentConfig(system_instruction=system, response_mime_type="application/json",
                                           temperature=0.0, http_options=types.HttpOptions(timeout=20000)))
    raw = (resp.text or "").strip()
    raw = re.sub(r"^```(?:json)?|```$", "", raw, flags=re.M).strip()
    data = json.loads(raw)
    return data if isinstance(data, dict) else {}


def build_profile(fields: dict, filename: str, hint: int | None) -> dict:
    week = fields.get("post_op_week")
    if not isinstance(week, int) or not 0 <= week <= 52:
        week = hint if isinstance(hint, int) and 0 <= hint <= 52 else 4
    p = phase(week)
    flex = fields.get("max_flexion_deg")
    if not isinstance(flex, int) or not 0 < flex <= 180:
        flex = p["max_flexion_deg"]
    flex = min(flex, p["max_flexion_deg"])  # clamps: a document can never widen the phase window
    side = fields.get("surgical_side")
    side = side if side in ("L", "R") else "L"
    graft = fields.get("graft_type") or "Hamstring autograft (ACL-R)"
    name = (fields.get("patient_name") or "Simulated Patient").strip()[:40]
    contra = [c for c in (fields.get("contraindications") or []) if isinstance(c, str)][:6]
    if not contra:
        contra = [f"Knee flexion capped at {flex} deg (post-op week {week})",
                  "Avoid medial knee collapse (valgus) during closed-chain mini squats",
                  "Stop progression immediately if VAS pain >= 6/10 or acute effusion occurs"]
    plan = [
        {"exercise": "slr", "target_reps": p["target_reps"], "max_angle_deg": p["max_slr_deg"],
         "sets": 2, "frequency": "Daily", "focus": "Zero extension lag (< 15 deg knee bend)"},
        {"exercise": "mini_squat", "target_reps": p["target_reps"], "max_angle_deg": flex,
         "sets": 2, "frequency": "5x / week", "focus": "Track the knee over the 2nd toe, avoid valgus"},
    ]
    if week >= 2:
        plan.append({"exercise": "seated_flexion", "target_reps": p["target_reps"], "max_angle_deg": flex,
                     "sets": 2, "frequency": "Daily", "focus": "Smooth flexion to the phase cap"})
    return {
        "patient_id": "mock_user_01",
        "patient_name": f"{name} (Simulated)",
        "post_op_week": week,
        "graft_type": graft,
        "surgical_side": side,
        "max_flexion_deg": flex,
        "max_slr_deg": p["max_slr_deg"],
        "contraindications": contra,
        "clinician_notes": f"Parsed from {filename}. {p['phase_label']}. Prototype demo data only - not medical advice.",
        "weekly_plan": plan,
        "source_document": filename,
    }


@app.post("/api/onboarding")
async def onboarding(file: UploadFile = File(...), post_op_week_hint: str | None = Form(None)):
    """Parse a (simulated) discharge summary into a guarded weekly plan. Three layers, never 500."""
    raw = await file.read()
    if len(raw) > 10 * 1024 * 1024:
        return {"error": "file too large"}
    text = pdf_text(raw)
    hint = None
    if post_op_week_hint and str(post_op_week_hint).strip().isdigit():
        hint = int(str(post_op_week_hint).strip())
    fields, parser = {}, "regex"
    if os.environ.get("GEMINI_API_KEY") and len(text.strip()) > 40:
        try:
            fields = llm_extract(text)
            parser = "llm"
        except Exception as e:
            print("onboarding llm failed:", repr(e))
            fields = {}
    fallback = regex_extract(text)
    for k, v in fallback.items():
        if fields.get(k) in (None, "", []):
            fields[k] = v
    profile = build_profile(fields, file.filename or "upload.pdf", hint)
    profile["parser"] = parser if fields else "regex"
    return profile


# ---------------------------------------------------------------------------------------------
# Reference-rep templates: the "standard" the user is compared against
# ---------------------------------------------------------------------------------------------

class ReferenceTemplate(BaseModel):
    exercise: str = "mini_squat"
    view: str = "front"
    label: str = Field("Reference rep", max_length=80)
    points: list[list[float]] = Field(min_length=5, max_length=200)  # [[phase 0..1, angle deg], ...]
    peak: float = Field(ge=0, le=180)
    duration_sec: float = Field(ge=0.1, le=60)

    @field_validator("exercise")
    @classmethod
    def _ex(cls, v):
        v = norm_exercise(v) or v
        if v not in EXERCISES:
            raise ValueError("exercise not in whitelist")
        return v

    @field_validator("points")
    @classmethod
    def _pts(cls, v):
        for p in v:
            if len(p) != 2 or not (0 <= p[0] <= 1) or not (0 <= p[1] <= 180):
                raise ValueError("points must be [phase 0..1, angle 0..180]")
        return v


def get_template(exercise: str) -> dict | None:
    ex = norm_exercise(exercise) or exercise
    with db() as c:
        row = c.execute("select id,ts,exercise,view,label,points,peak,duration_sec from templates "
                        "where exercise=? order by ts desc limit 1", (ex,)).fetchone()
    if not row:
        return None
    keys = ["id", "created_at", "exercise", "view", "label", "points", "peak", "duration_sec"]
    d = dict(zip(keys, row))
    d["points"] = json.loads(d["points"])
    d["source"] = "reference"
    return d


@app.post("/api/reference")
def save_reference(b: ReferenceTemplate):
    with db() as c:
        cur = c.execute("insert into templates(ts,exercise,view,label,points,peak,duration_sec) "
                        "values(?,?,?,?,?,?,?)",
                        (time.time(), b.exercise, b.view, b.label, json.dumps(b.points), b.peak, b.duration_sec))
        tid = cur.lastrowid
    return {"ok": True, "id": tid, "exercise": b.exercise, "created_at": time.time()}


@app.get("/api/reference")
def read_reference(exercise: str = "mini_squat"):
    t = get_template(exercise)
    return t or {"source": "none", "exercise": norm_exercise(exercise) or exercise}


# ---------------------------------------------------------------------------------------------
# Adherence nudge (Duolingo loop). Real send when configured, explicitly flagged when not.
# ---------------------------------------------------------------------------------------------

class NudgeRequest(BaseModel):
    patient_id: str = "mock_user_01"
    channel: str = "telegram"


def streak_days(patient_id: str) -> int:
    with db() as c:
        rows = c.execute("select distinct date(ts,'unixepoch','localtime') d from sessions "
                         "where patient_id=? order by d desc", (patient_id,)).fetchall()
    days = [r[0] for r in rows]
    if not days:
        return 0
    from datetime import date, timedelta
    streak, cursor = 0, date.today()
    if days[0] != cursor.isoformat():
        cursor = cursor - timedelta(days=1)
        if days[0] != cursor.isoformat():
            return 0
    for d in days:
        if d == cursor.isoformat():
            streak += 1
            cursor -= timedelta(days=1)
        elif d < cursor.isoformat():
            break
    return streak


def build_nudge(patient_id: str, channel: str) -> tuple[str, str]:
    s = streak_days(patient_id)
    plan = next_plan(patient_id, 4)
    ex = plan["exercise"].replace("_", " ")
    msg = (f"Hi Alex! Your {s}-day ACL rehab streak is at risk. "
           f"A gentle {ex} session (within your {plan['max_flexion_deg']} deg phase cap) keeps the knee on track today.")
    recipient = os.environ.get("TELEGRAM_CHAT_ID") or "@kinepilot_demo_patient"
    return msg, recipient


def send_nudge(channel: str, message: str, recipient: str) -> tuple[bool, str]:
    token = os.environ.get("TELEGRAM_BOT_TOKEN")
    chat = os.environ.get("TELEGRAM_CHAT_ID")
    if channel == "telegram":
        if not (token and chat):
            return False, "not sent: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to enable a real send"
        try:
            data = urllib.parse.urlencode({"chat_id": chat, "text": message}).encode()
            req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=data)
            with urllib.request.urlopen(req, timeout=8) as r:
                body = json.loads(r.read().decode())
            return bool(body.get("ok")), "telegram api ok" if body.get("ok") else f"telegram error: {body}"
        except Exception as e:
            return False, f"telegram send failed: {e!r}"
    if channel == "email":
        host = os.environ.get("SMTP_HOST")
        if not host:
            return False, "not sent: set SMTP_HOST/SMTP_TO to enable email"
        try:
            import smtplib
            from email.message import EmailMessage
            m = EmailMessage()
            m["Subject"] = "KinePilot - your ACL rehab streak"
            m["From"] = os.environ.get("SMTP_FROM", "kinepilot@example.com")
            m["To"] = os.environ.get("SMTP_TO", recipient)
            m.set_content(message)
            with smtplib.SMTP(host, int(os.environ.get("SMTP_PORT", "587")), timeout=8) as s:
                if os.environ.get("SMTP_USER"):
                    s.starttls()
                    s.login(os.environ["SMTP_USER"], os.environ.get("SMTP_PASS", ""))
                s.send_message(m)
            return True, "smtp ok"
        except Exception as e:
            return False, f"smtp send failed: {e!r}"
    return False, f"unknown channel {channel!r}"


@app.post("/api/nudge/demo")
def nudge_demo(req: NudgeRequest):
    message, recipient = build_nudge(req.patient_id, req.channel)
    delivered, detail = send_nudge(req.channel, message, recipient)
    return {"ok": True, "channel": req.channel, "recipient": recipient, "message": message,
            "sent_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "delivered": delivered,
            "detail": detail}


# ---------------------------------------------------------------------------------------------
# Session analysis
# ---------------------------------------------------------------------------------------------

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
        v = norm_exercise(v) or v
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
    return {k: {"min_week": v["min_week"], "view": v["view"], "muscles": v["muscles"],
                "legacy": v["legacy"], "source": v["source"]} for k, v in EXERCISES.items()}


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
                   r.knee_valgus_events, r.over_limit_events, r.avg_hold_sec, r.pain_score,
                   final["next_session_action"]))
        c.execute("insert into decisions values(?,?,?,?,?,?,?)",
                  (time.time(), r.patient_id, mode, json.dumps(rules), json.dumps(run.prop),
                   json.dumps({**{k: final[k] for k in ("next_session_action", "updated_max_flexion",
                                                        "updated_target_reps", "next_exercise")},
                               "question": run.question, "template_score": r.template_score,
                               "template_reps": r.template_reps}),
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


@app.get("/api/health")
def health():
    return {"ok": True, "agent": "llm" if os.environ.get("GEMINI_API_KEY") else "rules",
            "telegram": bool(os.environ.get("TELEGRAM_BOT_TOKEN") and os.environ.get("TELEGRAM_CHAT_ID"))}


# The legacy vanilla UI is Chinese; the competition requires an English demo. It stays reachable at
# /legacy for reference, but / is an English notice unless SERVE_LEGACY_UI=1.
LEGACY_NOTICE = """<!doctype html><meta charset="utf-8"><title>KinePilot API</title>
<body style="font:15px/1.6 system-ui;max-width:640px;margin:60px auto;padding:0 20px">
<h1 style="font-size:22px">KinePilot API</h1>
<p>This process serves the JSON API only. The application UI is the Next.js app in
<code>frontend/</code> (run <code>pnpm dev</code> &rarr; <a href="http://localhost:3000">localhost:3000</a>,
which proxies <code>/api/*</code> here).</p>
<p>API docs: <a href="/docs">/docs</a> &middot; health: <a href="/api/health">/api/health</a></p>
<p style="color:#666">The legacy standalone UI is still available at <a href="/legacy/">/legacy/</a>
(Chinese, reference only).</p></body>"""


@app.get("/")
def root():
    if os.environ.get("SERVE_LEGACY_UI") == "1":
        return RedirectResponse("/legacy/")
    return HTMLResponse(LEGACY_NOTICE)


if (ROOT / "web").exists():
    app.mount("/legacy", StaticFiles(directory=ROOT / "web", html=True), name="legacy")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
