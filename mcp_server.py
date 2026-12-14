"""KinePilot MCP server: exposes the rehab agent's tools to any MCP client (Claude Desktop, Claude Code, ...).
Same code paths as server.py, so the deterministic guardrails still have the last word.
Run (stdio): python mcp_server.py
Claude Code: claude mcp add kinepilot -- python <abs path>/mcp_server.py
"""
from pathlib import Path

from mcp.server.fastmcp import FastMCP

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
def analyze_session(patient_id: str, exercise: str, week: int, target_reps: int, completed_reps: int,
                    max_flexion_deg: float, pain_score: int, over_limit_events: int = 0,
                    knee_valgus_events: int = 0, extension_lag_events: int = 0, avg_hold_sec: float = 0,
                    last_answer: str = "") -> dict:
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
def recent_decisions(patient_id: str) -> list:
    """Audit log of the last 10 agent decisions: rule baseline, LLM proposal, guarded final plan, tool log."""
    return server.decisions(patient_id)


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
def send_reminder(patient_id: str, channel: str = "telegram") -> dict:
    """Send the streak reminder via telegram or email (preview only if that channel is not configured)."""
    if channel not in ("telegram", "email"):
        raise ValueError("channel must be telegram or email")
    return server.send_nudge(patient_id, channel)


if __name__ == "__main__":
    mcp.run()
