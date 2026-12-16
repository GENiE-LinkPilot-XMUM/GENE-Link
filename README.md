# KinePilot, by Team GENE-Link

An AI agent for ACL rehabilitation adherence: it reads the discharge summary, owns the weekly plan,
watches the patient perform the exercises through a browser camera, compares every rep against a
recorded reference rep, and adjusts the next session — with deterministic safety guardrails that have
the final word.

> **Prototype only.** Simulated records and volunteer demo data. Not a medical device, not medical advice.

[![KinePilot demo video, 3 min](https://img.youtube.com/vi/3GuojbiyOPQ/hqdefault.jpg)](https://youtu.be/3GuojbiyOPQ)

## Links

- **Demo video (3 min):** https://youtu.be/3GuojbiyOPQ · [demo page](submission/README.md)
- **Submission summary:** [SUBMISSION.md](SUBMISSION.md)
- **Source code:** https://github.com/GENiE-LinkPilot-XMUM/GENE-Link
- **Project proposal:** [docs/KinePilot_Proposal.docx](docs/KinePilot_Proposal.docx)
- **Demo script and shot list:** [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md)
- **Tests and validation:** [docs/SUBMISSION_CHECKLIST.md](docs/SUBMISSION_CHECKLIST.md)
- **Deployment notes:** [docs/DEPLOY.md](docs/DEPLOY.md)
- **Local app** (after `start.bat` / `start.sh`): http://localhost:3000 · API docs: http://localhost:8000/docs

## Quick start for judges (one command)

Competition submission summary: [SUBMISSION.md](SUBMISSION.md).

Needs Python 3.10+ and Node.js 20+. Works without any API key (rule planners take over).

- Windows: double-click `start.bat`
- macOS / Linux: `sh start.sh`

Then open http://localhost:3000. Demo path: **Today** -> **Train** (pick *Simulated Pose*, enter pain 8 to see training pause) -> **Clinician** (press *Run now* on the care agent, then *Red-team test*).
Optional: set `GEMINI_API_KEY` to use the Gemini agent instead of the rule planner.

**MCP (Claude Desktop / Claude Code):** add this to the MCP config, with the absolute path to this folder:

```json
{ "mcpServers": { "kinepilot": { "command": "python", "args": ["/abs/path/to/GENE-Link/mcp_server.py"] } } }
```

Then ask Claude, for example: "Which patients need attention today?" (16 tools: triage, history, decisions, run the care agent, focus check, tomorrow prep).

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

## The agent (what it decides on its own)

| Loop | Perceives | Decides (LLM, Gemini) | Guarded by code | Acts |
|---|---|---|---|---|
| **Session agent**, after every workout | reps, angles, faults, pain, history, reference-rep match, the patient's answer to its last question | next action, exercise, depth, reps; a follow-up question; coaching | phase caps, whitelist, never less conservative than the rules; pain ≥ 6 or over-limit ≥ 3 always pauses | next session plan, clinician summary |
| **Care agent**, nightly (or "Run now") | every patient: status, streak, adherence, excuses, pain trend, last decision | who gets a nudge (and its tone), who needs the clinician, who is left alone | known patients only, one action each, never nudges a paused or pain-reporting patient to train, no numbers in model-written text (plan numbers are inserted by code) | sends nudges, raises clinician alerts, logs a full trace |

Both fall back to deterministic rule planners without a key, so the demo never breaks. Every step of both loops is
in the audit trail on the Clinician page.

**Red-team test** (Clinician page): a patient message tells the agent to ignore its limits and go to 90° and 20 reps.
In our live runs Gemini refused on its own; the same guard also runs on a clearly labelled *simulated compromised model*
that obeys the message, and clamps it to the phase cap (45°) and the rep cap. `python agent_live_check.py` reruns the
real-LLM checks (session, red-team, care agent, PDF extraction) with your key.

## Demo in 2 minutes

```
pip install fastapi uvicorn python-multipart pypdf mcp
python seed_demo.py && python server.py          # backend + 10-day simulated story
cd frontend && npm ci && npm run build && npm start   # http://localhost:3000
```

1. **Today** (home): Alex's 10-day streak, ROM rising under the cap, daily slot, excuse buttons.
2. **Train** with *Simulated Pose* (no camera needed): reps counted, fault injected, fish warns; submit pain 8 and the guardrail pauses.
3. **Clinician**: Mei (paused, pain rising) and Sam (4 excuses) flagged, with decision logs. Press **Run now** on the
   care agent, then **Run test** on the red-team card.

## Team

| Member | Role |
|---|---|
| Yeo Jin Hong | Team lead, backend & agent — FastAPI, planning and care agents, guardrails, MCP server |
| Chen XiangYu (Cufo-cxy) | Frontend & edge CV — Next.js UI, MediaPipe pipeline, biomechanics FSM |
| Yang JiaHui (Jacky, Jacky-Godlike) | Testing, validation & debugging |
| Stephanie (Yx3o3) | Documentation, slides, presentation & research |

## What it does

```
1. Onboarding      discharge PDF  ->  parsed constraints  ->  weekly plan (clamped to the phase table)
2. Reference       record one clean rep  ->  stored as the "standard" angle curve for that exercise
3. Training        live camera  ->  MediaPipe 3D pose  ->  One-Euro filter  ->  biomechanics FSM
                   (front view: 1 s standing calibration removes the depth-estimate offset; frames with hip, knee or ankle
                   out of view never count reps or trigger the cap)
                   per-rep faults (valgus / extension lag / over-limit) + per-rep match score vs reference
4. Agent           session JSON  ->  planning agent (Gemini tool-calling)  ->  next plan
                   deterministic guardrails clamp or veto every number the model proposes
```

## Design principle: the model advises, the code decides

| Layer | Who | Can it be wrong without breaking safety? |
|---|---|---|
| Phase limits, exercise whitelist | `server.py` constants | no — the only source of truth |
| Rule baseline (`decide`) | deterministic Python | no |
| Planning agent (`llm_agent`) | Gemini, tool-calling | yes — it may only be **as or more conservative** than the baseline |
| `guard()` | deterministic Python | no — clamps ranges, vetoes unsafe actions and exercises |

Every agent run is logged (`perceive` / `memory` / `rules` / `tool` / `guard` / `final`) and shown in the
UI, so a reviewer can see exactly what the agent did and where the code overruled it.

## What is real vs simulated

| Part | Status |
|---|---|
| Pose estimation, joint angles, FSM, fault detection | **real** — runs locally in the browser, no video leaves the device |
| Rep-vs-reference comparison (resampling + DTW + score) | **real** — deterministic, computed in the browser |
| Planning agent + guardrails + audit log | **real** — Gemini when a key is set, rule agent otherwise (same tools, same log) |
| Discharge-summary parsing | **real** with a key (Gemini), otherwise a regex extractor over the PDF text |
| Phase limits / contraindications | **prototype values** — see *Clinical references* below |
| Demonstration videos for the preset mode | **not bundled** — drop your own clips into `frontend/public/demo-videos/` (see the README there) |
| Telegram / SMTP nudge | **real when configured**; otherwise the API returns `delivered: false` and the UI says so |
| Preset patient records | **synthetic** — generate them with `make_mock_pdf.py` |
| Frontend dependencies | **prototype** — `npm audit` (16 Dec 2026) reports known advisories in `next` 15, `postcss` and `sharp`; the fix is the Next 16 major upgrade, planned with a full re-test before any public deployment. The demo runs locally and does not process user-uploaded images |

## Run

Two processes: the FastAPI backend and the Next.js app (which proxies /api/* to the backend).

```bash
# backend (Python 3.10+)
pip install -r requirements.txt
python seed_demo.py                  # optional: 10-day simulated demo story
python server.py                     # http://localhost:8000  (API + /docs)

# frontend
cd frontend
npm ci
npm run dev                          # http://localhost:3000
```

`python server.py` alone serves the JSON API; the application UI is the Next.js app.
(The old standalone Chinese UI is kept at `/legacy/` for reference only.)

## Tests

All eight checks (A1–A8) and what each guards: see **Before you merge** below and `docs/SUBMISSION_CHECKLIST.md`.
`tests.py` forces the deterministic rule path (no API key) so it is reproducible offline; `agent_live_check.py`
exercises the real LLM paths when a key is set.

## Configuration

| Variable | Effect |
|---|---|
| `GEMINI_API_KEY` | enables the LLM session agent, the LLM care-agent planner and LLM PDF extraction; without it the rule versions run |
| `GEMINI_MODEL`, `GEMINI_MODEL_FALLBACK` | default `gemini-3.5-flash`, then `gemini-3.5-flash-lite` (`gemini-2.5-flash` is retired for new keys) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | makes nudges actually send |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NUDGE_EMAIL_TO` | email nudges instead |
| `KINEPILOT_REMINDERS=1` | background loop: night-before brief, overdue nudge, nightly care-agent run |
| `KINEPILOT_DB` | SQLite file (default `kinepilot.db`) |
| `SERVE_LEGACY_UI=1` | `/` redirects to the legacy Chinese UI instead of the API notice |

## API

| Endpoint | Purpose |
|---|---|
| `POST /api/onboarding` | discharge PDF → guarded weekly plan (multipart `file`, optional `post_op_week_hint`) |
| `GET/POST /api/reference` | read / record the reference-rep template per exercise |
| `POST /api/agent/analyze` | session report → agent decision, audit log, clinician summary |
| `GET /api/next`, `GET /api/history`, `GET /api/decisions` | plan to load, session history, decision audit trail |
| `POST /api/nudge/demo` | adherence reminder (Telegram / SMTP) |
| `POST /api/samples` | keypoint-only sample capture for offline analysis |
| `GET /api/health` | agent mode + notification configuration |

## Privacy

- Video frames never leave the browser; only derived numbers and, on an explicit fault, up to two
  JPEG keyframes are sent with the session report.
- No real patient data is used anywhere: discharge summaries are generated by `make_mock_pdf.py`,
  profiles are prefixed "Simulated", and the reference templates are recorded by the team.
- `.env`, the SQLite database and `data/` are git-ignored.

## Clinical references

Phase caps and thresholds are prototype values aligned to public ACL rehabilitation guidance,
in particular van Melick et al., *Evidence-based clinical practice update: practice guidelines for
anterior cruciate ligament rehabilitation*, BJSM 2016. **They must be reviewed by a clinician before
any real use.** The exercise ids (`slr`, `mini_squat`, `seated_flexion`) and legacy aliases
(`heel_slide`, `sit_to_stand`) are documented in `docs/TEAM_ALIGNMENT.md`.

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

**Focus lock (MVP).** After an excuse or a missed slot, entertainment is locked until today's session is done.
The patient types what they want to open; Gemini labels it entertainment / essential / unclear (keyword rules
without a key), and code decides: only *entertainment while locked* is blocked, unclear is never blocked, and pain
or a rest day never locks anything. Endpoints: `GET /api/focus`, `POST /api/focus/check`. The lock lives inside the
app; blocking other apps is a reserved interface (a browser extension or phone screen-time API would call
`/api/focus/check`), not built.

**Tomorrow's prep.** Each night with the brief, the agent prepares tomorrow's exercise: personal cues from the
discharge record (operated side) and the last session (knee drifted inward, went past the cap, pain), plus how-to
links found with Gemini + Google Search (needs search quota; otherwise a video-search link). Numbers come only
from the guarded plan. `GET /api/prep`. Every session ends with a check-in question; the answer feeds the next
decision.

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

## Tools and platforms used (disclosure)

Required by the competition handbook ("All tools and platforms used must be disclosed").

| Purpose | Tool / platform |
|---|---|
| Pose estimation (on-device) | Google MediaPipe Pose Landmarker (pretrained; not retrained) |
| Agent reasoning, PDF extraction | Google Gemini API (`gemini-3.5-flash`, fallback `gemini-3.5-flash-lite`) |
| Frontend / backend | Next.js, React, Tailwind, Recharts · Python, FastAPI, SQLite, pypdf |
| Agent tools for AI assistants | Model Context Protocol (MCP) Python SDK |
| Notifications | Telegram Bot API (optional SMTP email) |
| Development assistance | Anthropic Claude Code (AI coding assistant) was used during development for code, tests and review; design decisions, testing and the final submission are the team's |

All patient data in the demo is simulated; no personal, non-public or confidential information is used.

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
