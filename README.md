# GENIE-LINK健灵

AI agent for ACL rehabilitation adherence coaching. Runs a pose model in the browser, and an LLM planning agent behind deterministic safety guardrails.

> **Not medical advice.** Demo only, simulated records / volunteers only. Not a medical device.

## Author

- **Yeo Jin Hong** — Leader
- **Chen XiangYu** — HACKER
- **Yang JiaHui** -BACKEND

## How it works

- `server.py` — FastAPI backend, also serves `web/`. Phase limit table (`PHASES`), exercise whitelist, planning agent (Gemini tool-calling, rule-based fallback). Code clamps all numeric output; the LLM only writes `coaching_feedback`.
- `web/` — static ES modules. MediaPipe Pose Landmarker runs locally (wasm + model in `web/vendor/`), works offline, no video leaves the browser.
- `train.py`, `tests.py` — training script and guardrail tests.

## Run

```
pip install fastapi uvicorn python-multipart pypdf
python server.py   # http://localhost:8000
python tests.py
```

Optional: set `GEMINI_API_KEY` as an environment variable. Without it the agent falls back to rule-based text.

New frontend: `cd frontend && npm ci && npm run dev` (http://localhost:3000, proxies `/api/*` to port 8000).

### Endpoints (contract in `docs/TEAM_ALIGNMENT.md`)

`/api/plan`, `/api/next`, `/api/history`, `/api/decisions`, `/api/exercises`, `POST /api/agent/analyze`,
`POST /api/onboarding` (discharge PDF -> profile + weekly plan), `GET /api/dashboard`, `POST /api/nudge/demo`.
Exercise IDs: `slr`, `mini_squat`, `seated_flexion` (old `heel_slide` / `sit_to_stand` still accepted).

Simulated discharge PDFs for the demo: `samples/` (regenerate with `python samples/make_discharge_pdfs.py`).

Nudge channels send for real only when configured (environment variables, never commit them):
`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, or `SMTP_HOST` + `NUDGE_EMAIL_TO` (+ `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`).
Otherwise it returns a preview (`channel: "mock_preview"`).

### MCP server

`mcp_server.py` exposes the agent to any MCP client (same guardrails), 13 tools:
- Patient care: `phase_limits`, `list_exercises`, `onboard_from_pdf`, `analyze_session`, `today_plan`
- Anti-procrastination: `set_schedule`, `log_excuse`, `night_brief`, `send_reminder`
- Clinician: `patient_history`, `recent_decisions`, `adherence_report`, `at_risk_patients`

### Anti-procrastination

Each patient fixes a daily time tied to a habit ("19:00, after dinner"). Status: upcoming / due / overdue / done / rest.
Excuses turn into the smallest safe action: no time or tired gives a 1-set mini session, forgot gives start now,
pain always gives rest (never "push through"). With `KINEPILOT_REMINDERS=1` the server sends tomorrow's brief after
21:00 and an overdue nudge 30 min after the slot, each at most once a day. Endpoints: `POST /api/schedule`,
`GET /api/schedule/today`, `POST /api/excuse`, `GET /api/adherence`, `GET /api/brief`.

Submission and rehearsal checklist: `docs/SUBMISSION_CHECKLIST.md`.

```
pip install mcp pypdf
python test_mcp.py          # end-to-end over stdio: every tool + bad input, temp DB, no network
```

Claude Code picks it up from `.mcp.json` when opened in this folder. Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "kinepilot": { "command": "python", "args": ["/abs/path/to/mcp_server.py"] } } }
```

Set `KINEPILOT_DB` to choose the SQLite file (default `kinepilot.db` next to `server.py`, shared with the web app).

### Pixel pet

Big Fat Fish (`frontend/src/components/PixelPet.tsx`) shows every voice cue as a mood and speech bubble,
reads the agent's coaching aloud, and speaks page guidance when tapped.

## License

MIT
