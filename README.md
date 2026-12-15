# GENIE-LINK健灵

AI agent for ACL rehabilitation adherence coaching. Runs a pose model in the browser, and an LLM planning agent behind deterministic safety guardrails.

> **Not medical advice.** Demo only, simulated records / volunteers only. Not a medical device.

## Why it matters

After ACL reconstruction, recovery depends on months of daily home exercise, and that is where patients drift:
they skip sessions, push too far too early, or train through pain. KinePilot closes the loop between the patient
at home and the clinician:

| Who | What they get |
|---|---|
| Patient | Live form check in the browser (knee valgus, extension lag, over-cap angle) with voice cues and a pixel pet coach; a fixed daily slot; excuses turned into the smallest safe action |
| Agent | Plans the next session from history and pain, **inside** limits it cannot exceed |
| Clinician | Triage of who needs attention and why, with the audit trail behind every decision; also as MCP tools for any AI assistant |

**Safety by construction.** The LLM never sets a number, and neither does the browser: the post-op week that sets
the caps can never exceed the discharge record. Caps and reps come from code; the agent may only be as
conservative as the rules or more. `verify.py` checks this on every combination of a bounded input domain
(~5.7M cases), and planted bugs make it fail.

**Privacy by design.** Pose runs on-device; video never leaves the browser. Works offline without any API key.

| Patient: live form check | Patient: dashboard and daily slot | Clinician: triage and audit trail |
|---|---|---|
| ![Knee valgus caught live](docs/screenshots/rehab-valgus.jpg) | ![Dashboard](docs/screenshots/dashboard.jpg) | ![Clinician triage](docs/screenshots/clinician.jpg) |

## Demo in 2 minutes

```
pip install fastapi uvicorn python-multipart pypdf mcp
python seed_demo.py && python server.py          # backend + 10-day simulated story
cd frontend && npm ci && npm run build && npm start   # http://localhost:3000
```

1. **Today** (home): Alex's 10-day streak, ROM rising under the cap, daily slot, excuse buttons.
2. **Train** with *Simulated Pose* (no camera needed): reps counted, fault injected, fish warns; submit pain 8 and the guardrail pauses.
3. **Clinician**: Mei (paused, pain rising) and Sam (4 excuses) flagged, with decision logs.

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

### Demo data, clinician view, verification

- `python seed_demo.py` fills a 10-day simulated story through the real agent: Alex (on track), Mei (pain rising,
  paused by the guardrail), Sam (frequent excuses). Open `/clinician` to see who needs attention and why, with the
  guardrail audit trail behind every decision.
- `python verify.py` checks every safety invariant on every combination of a bounded input domain (about 5.7 million
  cases: all post-op weeks, all pain scores, adversarial LLM proposals), plus a monotone schedule clock, streaks and
  parser fuzzing. Invariants: pain >= 6 or over-limit >= 3 always pauses; flexion never exceeds the phase cap; the
  agent is never less conservative than the rules; excuses never raise the plan; pain always means rest.
  Planting any of these bugs makes it fail.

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

## Before you merge (every PR)

Start from the latest `main` (`git pull`) so you never undo someone's fix in a merge conflict. Then:

```
python tests.py && python test_mcp.py && python verify.py && python parity.py
cd frontend && npx tsc --noEmit && npm run test:fsm && npm run build && cd ..
python smoke_ui.py        # opens every page in headless Chrome, checks the key content, saves screenshots
```

All must pass. Then open the PNGs in `smoke_out/` and look: the tests check content, not how it looks.
What each check guards: `docs/SUBMISSION_CHECKLIST.md`.

## License

MIT
