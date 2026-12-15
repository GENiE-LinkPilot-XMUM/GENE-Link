"""KinePilot MCP server: exposes the rehab agent's tools to any MCP client (Claude Desktop, Claude Code, ...).
Same code paths as server.py, so the deterministic guardrails still have the last word.
Run (stdio): python mcp_server.py
Claude Code: claude mcp add kinepilot -- python <abs path>/mcp_server.py
"""
from pathlib import Path
from typing import Annotated, Literal

from mcp.server.fastmcp import FastMCP
from pydantic import Field

import server

mcp = FastMCP("kinepilot")


@mcp.tool()
def phase_limits(week: int) -> dict:
    """Safety caps for a post-op week: max knee flexion, max SLR elevation, default reps."""
    week = max(0, min(week, 52))
    return {**server.phase(week), "max_slr_deg": server.slr_cap(week), "week": week}


@mcp.tool()
def list_exercises(week: int | None = None) -> dict:
    """Exercise whitelist (canonical IDs). With week, only exercises allowed at that week."""
    return {k: v for k, v in server.EXERCISES.items() if week is None or v["min_week"] <= week}


@mcp.tool()
def analyze_session(patient_id: str, exercise: Literal["slr", "mini_squat", "seated_flexion"],
                    week: Annotated[int, Field(ge=0, le=52, description="post-op week")],
                    target_reps: Annotated[int, Field(ge=1, le=server.MAX_REPS)],
                    completed_reps: Annotated[int, Field(ge=0, le=100)],
                    max_flexion_deg: Annotated[float, Field(ge=0, le=180, description="peak knee flexion seen")],
                    pain_score: Annotated[int, Field(ge=0, le=10, description="patient-reported pain 0-10")],
                    over_limit_events: Annotated[int, Field(ge=0)] = 0,
                    knee_valgus_events: Annotated[int, Field(ge=0)] = 0,
                    extension_lag_events: Annotated[int, Field(ge=0)] = 0,
                    avg_hold_sec: Annotated[float, Field(ge=0, le=600)] = 0,
                    last_answer: Annotated[str, Field(max_length=200)] = "") -> dict:
    """Run the planning agent on one session report and save it. Returns the guarded next-session plan.
    pain_score >= 6 or over_limit_events >= 3 always forces a pause."""
    r = server.Report(patient_id=patient_id, exercise=exercise, week=week, target_reps=target_reps,
                      completed_reps=completed_reps, max_flexion_deg=max_flexion_deg,
                      cap_flexion_deg=server.phase(week)["max_flexion_deg"], over_limit_events=over_limit_events,
                      knee_valgus_events=knee_valgus_events, extension_lag_events=extension_lag_events,
                      avg_hold_sec=avg_hold_sec, pain_score=pain_score, last_answer=last_answer)
    return server.analyze(r)


@mcp.tool()
def today_plan(patient_id: str) -> dict:
    """Today's plan and status for a patient: rest (paused by guardrail) | unscheduled | done | upcoming | due |
    overdue, with minutes to the slot and estimated session length."""
    return server.today_status(patient_id)


@mcp.tool()
def set_schedule(patient_id: str,
                 slot: Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="daily time HH:MM")],
                 anchor: Annotated[str, Field(max_length=40, description="habit it follows, e.g. after dinner")] = "",
                 channel: Literal["telegram", "email"] = "telegram") -> dict:
    """Fix the patient's daily training time, tied to an existing habit. Returns today's status."""
    return server.save_schedule(server.Schedule(patient_id=patient_id, slot=slot, anchor=anchor, channel=channel))


@mcp.tool()
def log_excuse(patient_id: str, kind: Literal["no_time", "tired", "forgot", "pain"],
               pain_score: Annotated[int | None, Field(ge=0, le=10)] = None) -> dict:
    """Record why the patient is skipping and get the smallest safe alternative: a mini session for no_time/tired,
    start-now for forgot, rest for pain. Never raises the plan; pain always means rest."""
    return server.handle_excuse(patient_id, kind, pain_score)


@mcp.tool()
def night_brief(patient_id: str, send: bool = False) -> dict:
    """Tomorrow's when/what/how-far/how-long message. send=true delivers it on the patient's channel."""
    msg = server.night_brief(patient_id)
    if not send:
        return {"patient_id": patient_id, "message": msg, "sent": False}
    channel = (server.load_schedule(patient_id) or {}).get("channel", "telegram")
    out = _send(patient_id, channel, msg)
    return {**out, "sent": out["channel"] != "mock_preview"}


@mcp.tool()
def focus_check(patient_id: str, activity: Annotated[str, Field(min_length=1, max_length=80)]) -> dict:
    """Is this activity (e.g. 'YouTube') locked right now? Entertainment is locked after a skipped slot or an
    excuse, until today's session is done. Pain or a rest day never locks anything."""
    return server.focus_check(server.FocusCheck(patient_id=patient_id, activity=activity))


@mcp.tool()
def prep_tomorrow(patient_id: str, refresh: bool = False) -> dict:
    """Tomorrow's exercise, personal cues from the discharge record and last session, and how-to links."""
    return server.prep_tomorrow(patient_id, refresh=refresh)


@mcp.tool()
def adherence_report(patient_id: str, days: Annotated[int, Field(ge=1, le=90)] = 14) -> dict:
    """Adherence over the last N days: active days, on-time days vs the slot, excuses by kind and weekday."""
    return server.adherence(patient_id, days)


@mcp.tool()
def run_care_agent() -> dict:
    """Run the care agent once now: it reviews every patient, plans nudges and clinician alerts (LLM when a key
    is set, rules otherwise), the guard vetoes unsafe or numeric patient text, then it acts. Returns actions + trace."""
    run = server.care_agent_run(kind="mcp")
    return {"mode": run["mode"], "actions": run["actions"], "trace": run["log"]}


@mcp.tool()
def at_risk_patients(days: Annotated[int, Field(ge=1, le=30)] = 7) -> dict:
    """Clinician triage: every patient needing attention (paused, pain rising, pain reported instead of training,
    overdue, inactive, many excuses). Pain reports are never counted as excuses."""
    return {"patients": server.at_risk(days)}


@mcp.tool()
def patient_history(patient_id: str, n: int = 10) -> dict:
    """Recent sessions (newest first), current streak in days, and the last 7 days' activity."""
    days, cal = server.streak(patient_id)
    return {"sessions": server.history(patient_id, max(1, min(n, 50))), "streak_days": days, "last_7_days": cal}


@mcp.tool()
def recent_decisions(patient_id: str) -> dict:
    """Audit log of the last 10 agent decisions (newest first): rule baseline, LLM proposal, guarded final plan,
    tool log. Shows exactly where guardrails vetoed or clamped the LLM."""
    # dict, not a bare list: an empty list reaches MCP clients as an empty, unreadable result
    return {"patient_id": patient_id, "decisions": server.decisions(patient_id)}


@mcp.tool()
def onboard_from_pdf(pdf_path: str, patient_id: str = "mock_user_01", week_hint: int | None = None) -> dict:
    """Parse a (simulated) discharge-summary PDF on this machine into a profile + weekly plan, and save it."""
    from pypdf import PdfReader
    p = Path(pdf_path)
    if p.suffix.lower() != ".pdf" or not p.is_file():
        raise ValueError("pdf_path must be an existing .pdf file")
    text = "\n".join(pg.extract_text() or "" for pg in PdfReader(p).pages[:10])
    profile = server.parse_discharge(text, patient_id, week_hint, p.name)
    server.save_profile(profile)
    return profile


@mcp.tool()
def send_reminder(patient_id: str, channel: Literal["telegram", "email"] = "telegram") -> dict:
    """Send the streak reminder via telegram or email (preview only if that channel is not configured)."""
    return _send(patient_id, channel)


def _send(patient_id: str, channel: str, msg: str | None = None) -> dict:
    # message text is always built by server code, never free text from the model
    try:
        return server.send_nudge(patient_id, channel, msg)
    except Exception as e:  # exception text could carry the bot URL/token: report the type only
        raise RuntimeError(f"{channel} send failed: {type(e).__name__}") from None


if __name__ == "__main__":
    mcp.run()
