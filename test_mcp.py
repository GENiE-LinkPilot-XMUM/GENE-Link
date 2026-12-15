"""End-to-end MCP test: starts mcp_server.py over stdio like a real client (Claude Desktop/Code) and calls every tool.
Run: python test_mcp.py   (uses a temp DB, no network, no API key)
"""
import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).parent
PDF = str(ROOT / "samples" / "Simulated_ACL_Week4_Discharge.pdf")
fails = []


def check(name, cond, detail=""):
    if not cond:
        fails.append(f"{name}: {detail}")


async def main():
    env = {k: v for k, v in os.environ.items() if k not in ("GEMINI_API_KEY", "TELEGRAM_BOT_TOKEN", "SMTP_HOST")}
    env["KINEPILOT_DB"] = str(Path(tempfile.mkdtemp()) / "mcp.db")
    params = StdioServerParameters(command=sys.executable, args=[str(ROOT / "mcp_server.py")], env=env,
                                   cwd=tempfile.gettempdir())  # clients launch from anywhere
    async with stdio_client(params) as (r, w), ClientSession(r, w) as s:
        init = await s.initialize()
        check("server name", init.serverInfo.name == "kinepilot", init.serverInfo.name)
        tools = {t.name: t for t in (await s.list_tools()).tools}
        want = {"phase_limits", "list_exercises", "analyze_session", "today_plan", "patient_history",
                "recent_decisions", "onboard_from_pdf", "send_reminder", "set_schedule", "log_excuse",
                "night_brief", "adherence_report", "at_risk_patients", "run_care_agent", "focus_check",
                "prep_tomorrow"}
        check("tool list", want == set(tools), sorted(tools))
        for t in tools.values():
            check(f"{t.name} has description", len(t.description or "") > 20)

        async def call(name, **args):
            res = await s.call_tool(name, args)
            text = res.content[0].text if res.content else ""
            if res.isError:
                return None, text
            sc = getattr(res, "structuredContent", None)
            if isinstance(sc, dict) and set(sc) == {"result"}:
                return sc["result"], text
            return (sc if sc is not None else json.loads(text)), text

        # happy path: onboarding -> session -> next plan -> history -> audit -> reminder
        p, _ = await call("phase_limits", week=4)
        check("phase 4", p == {"max_flexion_deg": 45, "target_reps": 10, "max_slr_deg": 45, "week": 4}, p)
        p, _ = await call("phase_limits", week=-5)
        check("phase clamps negative week", p and p["week"] == 0, p)
        ex, _ = await call("list_exercises", week=1)
        check("week1 excludes seated_flexion", ex and "seated_flexion" not in ex and "slr" in ex, ex)

        prof, err = await call("onboard_from_pdf", pdf_path=PDF, patient_id="demo")
        check("onboard", prof and prof["post_op_week"] == 4 and prof["patient_name"].startswith("Alex"), err)

        ok, err = await call("analyze_session", patient_id="demo", exercise="slr", week=4, target_reps=10,
                             completed_reps=10, max_flexion_deg=40, pain_score=1)
        check("analyze progress", ok and ok["next_session_action"] == "progress" and ok["agent_log"], err)
        bad, err = await call("analyze_session", patient_id="demo", exercise="mini_squat", week=4, target_reps=10,
                              completed_reps=10, max_flexion_deg=40, pain_score=8)
        check("pain 8 -> pause, 0 reps", bad and bad["next_session_action"] == "pause"
              and bad["updated_target_reps"] == 0 and bad["safety_alert"], err)
        lag, err = await call("analyze_session", patient_id="demo2", exercise="slr", week=4, target_reps=10,
                              completed_reps=10, max_flexion_deg=40, pain_score=0, extension_lag_events=4)
        check("ext lag -> downgrade", lag and lag["next_session_action"] == "downgrade", err)

        nxt, err = await call("today_plan", patient_id="demo")
        check("today after pause = rest", nxt and nxt["status"] == "rest" and nxt["plan"]["target_reps"] == 0, nxt or err)

        # anti-procrastination loop for a patient who is not paused
        sc, err = await call("set_schedule", patient_id="demo2", slot="19:00", anchor="after dinner")
        check("set_schedule", sc and sc["schedule"]["slot"] == "19:00", sc or err)
        e, err = await call("log_excuse", patient_id="demo2", kind="no_time")
        check("no_time -> mini", e and e["action"] == "mini" and e["plan"]["sets"] == 1, e or err)
        e, err = await call("log_excuse", patient_id="demo2", kind="pain", pain_score=7)
        check("pain -> rest + alert", e and e["action"] == "rest" and e["safety_alert"], e or err)
        b, err = await call("night_brief", patient_id="demo2")
        check("brief", b and "19:00 (after dinner)" in b["message"] and b["sent"] is False, b or err)
        b, err = await call("night_brief", patient_id="demo2", send=True)
        check("brief send -> preview", b and b["channel"] == "mock_preview" and b["sent"] is False, b or err)
        a, err = await call("adherence_report", patient_id="demo2")
        check("adherence", a and a["excuses"] == {"no_time": 1, "pain": 1}, a or err)
        fc, err = await call("focus_check", patient_id="demo2", activity="Netflix")
        check("focus check", fc and fc["category"] == "entertainment" and fc["blocked"] is False, fc or err)  # pain logged
        pr, err = await call("prep_tomorrow", patient_id="demo2")
        check("prep", pr and "resources" in pr, pr or err)
        rk, err = await call("at_risk_patients")
        ids = {p["patient_id"] for p in (rk or {}).get("patients", [])}
        flags2 = {p["patient_id"]: p["flags"] for p in (rk or {}).get("patients", [])}.get("demo2", [])
        check("at risk: paused flagged; pain report flagged as pain, not as an excuse",
              "demo" in ids and any("reported pain" in f for f in flags2)
              and not any("excuses" in f for f in flags2), rk or err)
        ca, err = await call("run_care_agent")
        nudged = {a["patient_id"] for a in (ca or {}).get("actions", []) if a["type"] == "nudge"}
        check("care agent over MCP: runs, never nudges the paused patient",
              ca and ca["mode"] == "rules" and ca["trace"][-1]["kind"] == "final" and "demo" not in nudged, ca or err)
        h, err = await call("patient_history", patient_id="demo", n=1000)
        check("history", h and len(h["sessions"]) == 2 and h["streak_days"] == 1 and len(h["last_7_days"]) == 7, h or err)
        d, err = await call("recent_decisions", patient_id="demo")
        d = (d or {}).get("decisions")
        check("decisions", isinstance(d, list) and len(d) == 2 and d[0]["final"]["next_session_action"] == "pause", d or err)
        d, err = await call("recent_decisions", patient_id="nobody")
        check("decisions empty", d and d["decisions"] == [], d or err)
        n, err = await call("send_reminder", patient_id="demo", channel="telegram")
        check("reminder preview", n and n["channel"] == "mock_preview" and "paused" in n["message"], n or err)

        # bad input must come back as a tool error, never kill the server
        for name, args, why in [
            ("analyze_session", dict(patient_id="x", exercise="deadlift", week=4, target_reps=10, completed_reps=10,
                                     max_flexion_deg=40, pain_score=0), "unknown exercise"),
            ("analyze_session", dict(patient_id="x", exercise="slr", week=4, target_reps=10, completed_reps=10,
                                     max_flexion_deg=40, pain_score=11), "pain out of range"),
            ("analyze_session", dict(patient_id="x", exercise="slr", week=99, target_reps=10, completed_reps=10,
                                     max_flexion_deg=40, pain_score=0), "week out of range"),
            ("onboard_from_pdf", dict(pdf_path=str(ROOT / "server.py")), "not a pdf"),
            ("onboard_from_pdf", dict(pdf_path=str(ROOT / "missing.pdf")), "missing file"),
            ("send_reminder", dict(patient_id="demo", channel="sms"), "bad channel"),
            ("set_schedule", dict(patient_id="demo", slot="7pm"), "bad slot"),
            ("log_excuse", dict(patient_id="demo", kind="lazy"), "bad excuse"),
            ("log_excuse", dict(patient_id="demo", kind="pain", pain_score=11), "pain out of range"),
            ("adherence_report", dict(patient_id="demo", days=0), "days out of range"),
        ]:
            out, err = await call(name, **args)
            check(f"reject {why}", out is None and err, out)
        alive, _ = await call("phase_limits", week=1)
        check("server alive after errors", alive and alive["max_flexion_deg"] == 30, alive)


asyncio.run(main())
print("\n".join(f"FAIL {f}" for f in fails) or "MCP E2E OK")
sys.exit(1 if fails else 0)
