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
def next_session(patient_id: str, week: int) -> dict:
    """What the patient should do next session (agent's last plan, re-bounded by the week's caps)."""
    return server.next_plan(patient_id, week)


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
    try:
        return server.send_nudge(patient_id, channel)
    except Exception as e:  # exception text could carry the bot URL/token: report the type only
        raise RuntimeError(f"{channel} send failed: {type(e).__name__}") from None


if __name__ == "__main__":
    mcp.run()
