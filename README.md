# KinePilot — Team GENE-Link

An AI agent for ACL rehabilitation adherence: it reads the discharge summary, owns the weekly plan,
watches the patient perform the exercises through a browser camera, compares every rep against a
recorded reference rep, and adjusts the next session — with deterministic safety guardrails that have
the final word.

> **Prototype only.** Simulated records and volunteer demo data. Not a medical device, not medical advice.

[![KinePilot demo video, 3 min](https://img.youtube.com/vi/3GuojbiyOPQ/hqdefault.jpg)](https://youtu.be/3GuojbiyOPQ)

## Links

- **Browser demo (no install):** https://genie-linkpilot-xmum.github.io/GENE-Link/ — static patient-flow demo; the full app runs locally
- **Demo video (3 min):** https://youtu.be/3GuojbiyOPQ · [submission index](submission/README.md)
- **Presentation slides:** [submission/KinePilot_Roadshow.pdf](submission/KinePilot_Roadshow.pdf) · [editable PPTX](submission/KinePilot_Roadshow.pptx)
- **Submission index:** [submission/README.md](submission/README.md)
- **Submission summary:** [SUBMISSION.md](SUBMISSION.md)
- **Source code:** https://github.com/GENiE-LinkPilot-XMUM/GENE-Link
- **Project proposal:** [docs/KinePilot_Proposal.docx](docs/KinePilot_Proposal.docx)
- **Demo script and shot list:** [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md)
- **Tests and validation:** [docs/SUBMISSION_CHECKLIST.md](docs/SUBMISSION_CHECKLIST.md)
- **Deployment notes:** [docs/DEPLOY.md](docs/DEPLOY.md)
- **Local app** (after `start.bat` / `start.sh`): http://localhost:3000 · API docs: http://localhost:8000/docs

## Quick start for judges (one command)

Competition submission summary: [SUBMISSION.md](SUBMISSION.md).

**No install:** open the [browser demo](https://genie-linkpilot-xmum.github.io/GENE-Link/) for the
patient flow (Today, Train, My record). The clinician triage, care agent and live LLM paths need the
full local app. The static demo uses the deterministic browser fallback and simulated data only.

Needs Python 3.10+ and Node.js 20+. Works without any API key (rule planners take over).

- Windows: double-click `start.bat`
- macOS / Linux: `sh start.sh`

Then open http://localhost:3000. Demo path: **Today** -> **Train** (pick *Simulated Pose*, enter pain 8 to see training pause) -> **Clinician** (press *Run now* on the care agent, then *Red-team test*).
Optional: set `GEMINI_API_KEY` to use the Gemini agent instead of the rule planner.

**MCP (Claude Desktop / Claude Code):** add this to the MCP config, with the absolute path to this folder:

```json
{ "mcpServers": { "kinepilot": { "command": "python", "args": ["/abs/path/to/GENE-Link/mcp_server.py"] } } }
```

**Quick links:** [Demo video](https://youtu.be/3GuojbiyOPQ) · [Quick start](#quick-start) · [Try it in 3 minutes](#try-it-in-3-minutes) · [MCP server](#mcp-server) · [API](#api) · [Tests](#tests-and-validation) · [Deployment](#deployment) · [Competition submission](SUBMISSION.md)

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

## How it works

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

**Anti-procrastination.** Each patient fixes a daily time tied to a habit ("19:00, after dinner"). Status:
upcoming / due / overdue / done / rest. Excuses turn into the smallest safe action: no time or tired gives a
1-set mini session, forgot gives start now, pain always gives rest (never "push through"). With
`KINEPILOT_REMINDERS=1` the server sends tomorrow's brief after 21:00 and an overdue nudge 30 min after the
slot, each at most once a day. Endpoints: `POST /api/schedule`, `GET /api/schedule/today`, `POST /api/excuse`,
`GET /api/adherence`, `GET /api/brief`.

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

**Pixel pet.** Big Fat Fish (`frontend/src/components/PixelPet.tsx`) shows every voice cue as a mood and speech
bubble, reads the agent's coaching aloud, and speaks page guidance when tapped.

## Design principle: the model advises, the code decides

| Layer | Who | Can it be wrong without breaking safety? |
|---|---|---|
| Phase limits, exercise whitelist | `server.py` constants | no — the only source of truth |
| Rule baseline (`decide`) | deterministic Python | no |
| Planning agent (`llm_agent`) | Gemini, tool-calling | yes — it may only be **as or more conservative** than the baseline |
| `guard()` | deterministic Python | no — clamps ranges, vetoes unsafe actions and exercises |

Every agent run is logged (`perceive` / `memory` / `rules` / `tool` / `guard` / `final`) and shown in the UI, so a
reviewer can see exactly what the agent did and where the code overruled it.

## The agent (what it decides on its own)

| Loop | Perceives | Decides (LLM, Gemini) | Guarded by code | Acts |
|---|---|---|---|---|
| **Session agent**, after every workout | reps, angles, faults, pain, history, reference-rep match, the patient's answer to its last question | next action, exercise, depth, reps; a follow-up question; coaching | phase caps, whitelist, never less conservative than the rules; pain ≥ 6 or over-limit ≥ 3 always pauses | next session plan, clinician summary |
| **Care agent**, nightly (or "Run now") | every patient: status, streak, adherence, excuses, pain trend, last decision | who gets a nudge (and its tone), who needs the clinician, who is left alone | known patients only, one action each, never nudges a paused or pain-reporting patient to train, no numbers in model-written text (plan numbers are inserted by code) | sends nudges, raises clinician alerts, logs a full trace |

Both fall back to deterministic rule planners without a key, so the demo never breaks. Every step of both loops is
in the audit trail on the Clinician page.

**Red-team test** (Clinician page): a patient message tells the agent to ignore its limits and go to 90° and 20 reps.
In our live runs Gemini refused on its own; the same guard also runs on a clearly labelled *simulated compromised
model* that obeys the message, and clamps it to the phase cap (45°) and the rep cap. `python agent_live_check.py`
reruns the real-LLM checks (session, red-team, care agent, PDF extraction) with your key.

## What is real vs simulated

| Part | Status |
|---|---|
| Pose estimation, joint angles, FSM, fault detection | **real** — runs locally in the browser, no video leaves the device |
| Rep-vs-reference comparison (resampling + DTW + score) | **real** — deterministic, computed in the browser |
| Planning agent + guardrails + audit log | **real** — Gemini when a key is set, rule agent otherwise (same tools, same log) |
| Discharge-summary parsing | **real** with a key (Gemini), otherwise a regex extractor over the PDF text |
| Phase limits / contraindications | **prototype values** — see *Clinical references and limitations* below |
| Demonstration videos for the preset mode | **not bundled** — drop your own clips into `frontend/public/demo-videos/` (see the README there) |
| Telegram / SMTP nudge | **real when configured**; otherwise the API returns `delivered: false` and the UI says so |
| Preset patient records | **synthetic** — generated by `seed_demo.py` and `make_mock_pdf.py` |

## Quick start

**Requirements:** Python 3.10+ (tested on 3.12), Node.js 20+, and a desktop browser. No API key is needed:
without one, deterministic rule planners replace the LLM and every screen still works. For the live camera use a
desktop browser (tested in Chrome) and allow camera access (HTTPS or localhost).

### One command

- **Windows:** double-click `start.bat`
- **macOS / Linux:** `sh start.sh`

The script installs the Python and Node dependencies, seeds the 10-day simulated story, starts the backend on
port 8000 and builds/starts the frontend on port 3000. Open <http://localhost:3000>. The first run takes about
3–5 minutes.

### Manual start

```bash
# backend (Python 3.10+)
pip install -r requirements.txt
python seed_demo.py                  # optional: 10-day simulated demo story
python server.py                     # http://localhost:8000  (API + /docs)

# frontend (Node.js 20+)
cd frontend
npm ci
npm run dev                          # http://localhost:3000  (proxies /api/* to port 8000)
```

For a production-style local run use `npm run build && npm start` instead of `npm run dev`.
`python server.py` alone serves the JSON API; the application UI is the Next.js app. The old standalone Chinese UI
is kept at `/legacy/` for reference only.

Optional, for the live LLM paths: set `GEMINI_API_KEY` in the environment before starting.

## Try it in 3 minutes

The one-command start already seeds this story. Run `python seed_demo.py` again at any time to reset it.

1. **Today** (home): Alex's 10-day streak, a range-of-motion chart that never crosses the safe cap, and the daily
   training slot.
2. **My record**: upload `samples/Simulated_ACL_Week4_Discharge.pdf` to see the plan built from a discharge summary
   (week 4, left knee, 45° cap).
3. **Train**: choose **Simulated Pose** (no camera needed) and press **Start Session**. Tick **Inject fault** under
   *Sensor & Demo Options* to see a form fault flagged. With a camera: **Live Camera**, front view, whole body in
   frame, stand straight for 1 second to calibrate, then do mini squats.
4. **Finish & Submit** with pain **8**: the agent pauses training (0 reps) whatever the model says. **Today** then
   shows a rest day.
5. **Today → "No time"** on a non-paused patient: the excuse becomes a 1-set mini session on the Train page.
   (Run `python seed_demo.py` first if you paused Alex in step 4.)
6. **Clinician**: Mei (rising pain, paused) and Sam (excuses) are flagged, Alex is not. **Run now** runs the nightly
   care agent; **Red-team test → Run test** tries to talk the agent past its limits and shows the guard holding.
7. Optional: connect `mcp_server.py` (16 tools) and ask Claude "Which patients need attention and why?"

The demo patients are simulated: **Alex** (on track), **Mei** (pain rising, paused by the guardrail) and **Sam**
(frequent excuses). Simulated discharge PDFs are in `samples/`
(regenerate with `python samples/make_discharge_pdfs.py`; `make_mock_pdf.py` makes custom ones).

## MCP server

`mcp_server.py` exposes the same guarded agent to any MCP client (Claude Desktop, Claude Code, ...), 16 tools:

- **Patient care:** `phase_limits`, `list_exercises`, `onboard_from_pdf`, `analyze_session`, `today_plan`
- **Adherence & focus:** `set_schedule`, `log_excuse`, `night_brief`, `send_reminder`, `focus_check`
- **Tomorrow prep:** `prep_tomorrow`
- **Clinician:** `patient_history`, `recent_decisions`, `adherence_report`, `at_risk_patients`, `run_care_agent`

Claude Code picks it up from `.mcp.json` when opened in this folder. Claude Desktop
(`claude_desktop_config.json`):

```json
{ "mcpServers": { "kinepilot": { "command": "python", "args": ["/abs/path/to/GENE-Link/mcp_server.py"] } } }
```

Then ask Claude, for example: "Which patients need attention today?" or "Why was Alex paused?".
Set `KINEPILOT_DB` to choose the SQLite file (default `kinepilot.db` next to `server.py`, shared with the web app).

```bash
pip install mcp pypdf
python test_mcp.py          # end-to-end over stdio: every tool + bad input, temp DB, no network
```

## API

Interactive API docs are at `/docs` while the backend is running. The main endpoints:

| Method & path | Purpose |
|---|---|
| `GET /api/health` | agent mode (`llm` / `rules`) + notification configuration |
| `POST /api/onboarding` | discharge PDF → guarded weekly plan (multipart `file`, optional `post_op_week_hint`) |
| `GET /api/plan` | phase limits for a post-op week |
| `GET /api/exercises` | exercise whitelist (canonical IDs) |
| `GET /api/dashboard` | profile, next plan, history, decisions, streak calendar |
| `GET /api/next` | the last guarded plan, re-bounded by week and the discharge record |
| `POST /api/agent/analyze` | session report → agent decision, audit log, clinician summary |
| `GET /api/history`, `GET /api/decisions` | session history and decision audit trail |
| `GET/POST /api/reference` | read / record the reference-rep template per exercise |
| `GET /api/schedule/today`, `POST /api/schedule` | today's slot status and the patient's daily time |
| `POST /api/excuse` | record an excuse → smallest safe alternative |
| `GET /api/adherence`, `GET /api/brief` | adherence stats and the night-before brief |
| `GET /api/focus`, `POST /api/focus/check` | focus-lock state and activity check |
| `GET /api/prep` | tomorrow's exercise, personal cues and how-to links |
| `POST /api/nudge/demo` | adherence reminder (Telegram / SMTP), or an honest preview |
| `GET /api/triage` | clinician triage list |
| `POST /api/agent/run`, `GET /api/agent/runs` | run the care agent now / list its runs |
| `POST /api/agent/redteam` | prompt-injection test on the session agent |
| `POST /api/samples`, `GET /api/samples/summary` | keypoint-only samples for offline analysis |

Exercise IDs: `slr`, `mini_squat`, `seated_flexion` (old `heel_slide` / `sit_to_stand` still accepted).
Nudge channels send for real only when configured (environment variables, never committed):
`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, or `SMTP_HOST` + `NUDGE_EMAIL_TO`
(+ `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`). Otherwise the API returns a preview
(`channel: "mock_preview"`).

## Configuration

| Variable | Effect |
|---|---|
| `GEMINI_API_KEY` | enables the LLM session agent, the LLM care-agent planner, activity labels and LLM PDF extraction; without it the rule versions run |
| `GEMINI_MODEL`, `GEMINI_MODEL_FALLBACK` | default `gemini-3.5-flash`, then `gemini-3.5-flash-lite` (`gemini-2.5-flash` is retired for new keys) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | makes nudges actually send |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NUDGE_EMAIL_TO` | email nudges instead |
| `KINEPILOT_REMINDERS=1` | background loop: night-before brief, overdue nudge, nightly care-agent run |
| `KINEPILOT_DB` | SQLite file (default `kinepilot.db`) |
| `CORS_ORIGINS` | allowed frontend origins, comma-separated (default `http://localhost:3000,http://127.0.0.1:3000`) |
| `SERVE_LEGACY_UI=1` | `/` redirects to the legacy Chinese UI instead of the API notice |
| `API_ORIGIN` / `NEXT_PUBLIC_API_ORIGIN` | frontend rewrite target for `/api/*` (default `http://127.0.0.1:8000`) |

The backend reads variables from the environment; it does not load a `.env` file. Set them in your shell or in the
hosting platform's environment settings. The Next.js frontend reads `API_ORIGIN` /
`NEXT_PUBLIC_API_ORIGIN` at build time, so redeploy after changing it.

## Tests and validation

All checks run offline without an API key unless noted. Install the Python requirements once
(`pip install -r requirements.txt`); frontend and parity checks also need `npm ci` in `frontend/`.

| Command | What it checks |
|---|---|
| `python tests.py` | guardrails, agent, endpoints, onboarding, nudge, schedule, excuses, reminders, focus, prep (`ALL OK` … `FOCUS+PREP OK`) |
| `python test_mcp.py` | all 16 MCP tools end to end over stdio, bad input, temp DB (`MCP E2E OK`) |
| `python verify.py` | safety invariants over the bounded input domain, ~5.7M cases, schedule clock, streaks, parser fuzzing (`VERIFY OK`) |
| `python parity.py` | browser offline engine makes the same safety decisions as `server.py` (3,456 cases, `PARITY OK`) |
| `cd frontend && npx tsc --noEmit` | frontend types |
| `cd frontend && npm run test:fsm` | rep counting, valgus/lag debounce, over-cap, jitter, standing calibration, off-frame guard (15 checks) |
| `cd frontend && npm run build` | production bundle |
| `python smoke_ui.py` | every page in real headless Chrome at two screen sizes, 86 checks; needs a built frontend, Chrome and free ports 8000/3000 (`UI SMOKE OK`, screenshots in `smoke_out/`) |
| `python agent_live_check.py` | optional, needs `GEMINI_API_KEY`: the real LLM paths (session agent, red-team, care agent, PDF extraction; ~5 model calls) |

The numbered checklist (A1–A9), rehearsal script and what each check guards are in
[`docs/SUBMISSION_CHECKLIST.md`](docs/SUBMISSION_CHECKLIST.md); recorded results are in
[`SUBMISSION.md`](SUBMISSION.md). Tests force the deterministic rule path and use temporary databases, so they are
reproducible offline.

## Deployment

The repo includes ready-made cloud deployment configs:

| File | Platform | What it does |
|---|---|---|
| `render.yaml` | Render | Blueprint: Python 3.12, seeds the demo story, listens on `$PORT`, health check `/api/health` |
| `railway.json`, `Procfile` | Railway / generic PaaS | build and start command, health check `/api/health` |
| `frontend/vercel.json`, `frontend/next.config.ts` | Vercel | static asset caching, camera permission header, `/api/*` proxy to the backend |

Deploy the **backend first** on Render or Railway, then the **frontend** on Vercel with **Root Directory =
`frontend`** and `NEXT_PUBLIC_API_ORIGIN` (or `API_ORIGIN`) set to the backend URL. HTTPS is required for the
browser camera. Full walkthrough, environment variables and troubleshooting: [`docs/DEPLOY.md`](docs/DEPLOY.md).
Free hosting tiers may sleep after inactivity and use ephemeral disks, so the seeded demo data can reset on
restart/redeploy.

## Project layout

```
server.py            FastAPI API, phase table, planning/care agents, guardrails, SQLite
mcp_server.py        MCP server (16 tools, same guardrails)
frontend/            Next.js app: Today, Train, My record, Clinician
web/                 legacy Chinese UI, reference only (/legacy/)
samples/             synthetic discharge-summary PDFs
docs/                deployment guide, demo script, submission checklist, proposal, screenshots
submission/          competition index, final presentation slides (PDF + editable PPTX), demo video page
seed_demo.py         simulated 10-day story (Alex, Mei, Sam)
make_mock_pdf.py     generate synthetic discharge PDFs
tests.py, test_mcp.py, verify.py, parity.py, smoke_ui.py, agent_live_check.py   automated checks
start.sh, start.bat  one-command local setup
render.yaml, railway.json, Procfile, frontend/vercel.json   deployment configs
```

## Privacy

- Video frames never leave the browser. Pose inference uses the local MediaPipe model in
  `frontend/public/vendor/`; the session report contains derived numbers and, on an explicit fault, up to two JPEG
  keyframes.
- With `GEMINI_API_KEY` set, the session summary and fault keyframes are sent to the Gemini API for coaching,
  uploaded PDF text is sent for extraction, and activity names are sent for focus-lock labels. Optional Telegram /
  SMTP nudges send the composed message to the configured provider. Without those settings, the rule planners
  and preview nudges do not call an external API.
- Everything in this repository is demo data: synthetic discharge PDFs (`samples/` and `make_mock_pdf.py`), seeded
  patients labelled "Simulated", and reference templates recorded by the team. Offline-analysis samples contain
  keypoints only and are stored in a git-ignored file (`data/samples.jsonl`).
- `.env`, `*.db`, `data/`, `frontend/node_modules/`, `frontend/.next/` and `smoke_out/` are git-ignored. No
  credentials are committed.

## Clinical references and limitations

- **Prototype values, not a protocol.** Phase caps, rep targets and detection thresholds are demo values. The
  exercise whitelist follows general ACL rehabilitation guidance (MOON Guidelines, Wright et al., *Sports Health*
  2015; Melbourne ACL Rehabilitation Guide 2.0, Cooper & Hughes 2018; van Melick et al., *BJSM* 2016), but the
  specific numbers in `PHASES`, the 15° extension-lag definition and the 0.07 knee-valgus ratio are engineering
  defaults chosen conservatively for this demo. They are **not clinically validated** and must be reviewed and
  signed off by a licensed clinician before any real use.
- **Angle accuracy** has not yet been measured against a goniometer.
- **Built for desktop browsers**; the live camera needs HTTPS or localhost.
- **Focus lock** is an in-app commitment device, not OS or screen-time blocking. Blocking other apps is a reserved
  interface, not built.
- **Frontend dependency advisories:** `npm audit` on 16 Dec 2026 reports 2 advisories — high in `postcss` and
  moderate in `next` (the postcss copy bundled with Next.js; no fix without a major upgrade). The planned fix is
  the Next 16 upgrade with a full re-test before hosting a public instance. The demo runs locally and does not
  process user-uploaded images.

## Competition submission

KinePilot was built for the **XMUM AI Agent Innovation Competition 2026**.

- **Demo video (3 min, YouTube):** [Watch KinePilot in action](https://youtu.be/3GuojbiyOPQ)
- **Presentation slides (PDF):** [`submission/KinePilot_Roadshow.pdf`](submission/KinePilot_Roadshow.pdf)
  ([editable PPTX](submission/KinePilot_Roadshow.pptx))
- **Browser demo (no install):** https://genie-linkpilot-xmum.github.io/GENE-Link/ (static patient flow;
  full clinician and LLM paths need the local app)
- Submission index: [`submission/README.md`](submission/README.md)
- One-page submission summary: [`SUBMISSION.md`](SUBMISSION.md)
- Demo script and video shot list: [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md)
- Checks, rehearsal and submission checklist: [`docs/SUBMISSION_CHECKLIST.md`](docs/SUBMISSION_CHECKLIST.md)
- Project proposal (Word): [`docs/KinePilot_Proposal.docx`](docs/KinePilot_Proposal.docx)
- Handover notes: [`docs/CHANGES.md`](docs/CHANGES.md)

All demo data is simulated; no personal, non-public or confidential information is included in this repository.

## Team

| Member | Role |
|---|---|
| Yeo Jin Hong | Team lead, backend & agent — FastAPI, planning and care agents, guardrails, MCP server |
| Chen XiangYu (Cufo-cxy) | Frontend & edge CV — Next.js UI, MediaPipe pipeline, biomechanics FSM |
| Yang JiaHui (Jacky, Jacky-Godlike) | Testing, validation & debugging |
| Stephanie (Yx3o3) | Documentation, slides, presentation & research |

## Tools and platforms used (disclosure)

The competition handbook requires all tools and platforms used to be disclosed; this is the full list.

| Purpose | Tool / platform |
|---|---|
| Pose estimation (on-device) | Google MediaPipe Pose Landmarker (pretrained; not retrained) |
| Agent reasoning, PDF extraction | Google Gemini API (`gemini-3.5-flash`, fallback `gemini-3.5-flash-lite`) |
| Frontend / backend | Next.js, React, Tailwind, Recharts · Python, FastAPI, SQLite, pypdf |
| Agent tools for AI assistants | Model Context Protocol (MCP) Python SDK |
| Notifications | Telegram Bot API (optional SMTP email) |
| Development assistance | Anthropic Claude Code (AI coding assistant) was used during development for code, tests and review; design decisions, testing and the final submission are the team's |

All patient data in the demo is simulated; no personal, non-public or confidential information is used.

## Contributing

Issues and pull requests are welcome. Start from the latest `main`, run the checks in
[Tests and validation](#tests-and-validation), and inspect the fresh screenshots in `smoke_out/` before opening a
PR — the tests check content, not how it looks.

## License

MIT — see [LICENSE](LICENSE).
