# KinePilot — GENIE-LINK

An AI agent for ACL rehabilitation adherence: it reads the discharge summary, owns the weekly plan,
watches the patient perform the exercises through a browser camera, compares every rep against a
recorded reference rep, and adjusts the next session — with deterministic safety guardrails that have
the final word.

> **Prototype only.** Simulated records and volunteer demo data. Not a medical device, not medical advice.

## Team

| Member | Role |
|---|---|
| Yeo Jin Hong | Team lead — project design, integration, pitch |
| Chen XiangYu | Edge CV & frontend — MediaPipe pipeline, biomechanics FSM, Next.js UI |
| Yang JiaHui | Backend & agent — FastAPI, planning agent, guardrails, onboarding, templates, nudge |

## What it does

```
1. Onboarding      discharge PDF  ->  parsed constraints  ->  weekly plan (clamped to the phase table)
2. Reference       record one clean rep  ->  stored as the "standard" angle curve for that exercise
3. Training        live camera  ->  MediaPipe 3D pose  ->  One-Euro filter  ->  biomechanics FSM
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

## Run

Two processes: the FastAPI backend and the Next.js app (which proxies `/api/*` to the backend).

```bash
# backend (Python 3.10+; 3.12 tested)
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python server.py                     # http://localhost:8000  (API + /docs)

# frontend
cd frontend
pnpm install
pnpm dev                             # http://localhost:3000
```

`python server.py` alone serves the JSON API; the application UI is the Next.js app.
(The old standalone Chinese UI is kept at `/legacy/` for reference only.)

## Tests

```bash
python tests.py     # ~60 assertions: guardrails, agent, onboarding, templates, nudge, samples
```

`tests.py` forces the deterministic rule path (no API key) so it is reproducible offline.

## Configuration

| Variable | Effect |
|---|---|
| `GEMINI_API_KEY` | enables the LLM planning agent and LLM-based PDF extraction; without it the rule agent runs |
| `GEMINI_MODEL` | default `gemini-2.5-flash` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | makes `/api/nudge/demo` actually send |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_TO` | email nudge instead |
| `SERVE_LEGACY_UI=1` | `/` redirects to the legacy Chinese UI instead of the API notice |
| `KINEPILOT_DEBUG=1` | print PDF-extraction errors |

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

## License

MIT
