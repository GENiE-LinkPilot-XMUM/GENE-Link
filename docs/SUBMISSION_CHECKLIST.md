# Submission checklist (deadline 2026-12-16)

## Official requirements (XMUM AI Agent Innovation Competition 2026 handbook)

- Submit online by **16 Dec 2026**: https://forms.gle/PuDyBVFuTLAFdotLA . **No amendments or resubmission after submitting.**
- Required: (1) **presentation slides** (concept, problem statement, proposed solution); (2) **AI Agent prototype / MVP**
  with access details. Optional: project proposal in Word.
- Everything in **English** (submission, slides, demo, on-site presentation).
- No personal, non-public or confidential (PNC) information anywhere. Demo data is simulated.
- All tools and platforms used must be disclosed (README "Tools and platforms used").
- Timeline: qualification review 17–18 Dec, shortlist 18 Dec, **final on-site at XMUM 20 Dec**: 10-min presentation
  + 5-min Q&A; 1–2 representatives, the **team leader must attend**.
- Scoring: Problem 20% · Innovation 20% · Functionality & technical 25% · Practical impact 20% · Presentation 15%.
- API reimbursement: up to RM150 per team, competition-related AI **API** expenses only, one claim per team, after the
  submission is verified. Email innovation@xmu.edu.my by **29 Dec 2026** with: student claim form signed by all
  members, official receipt/invoice, proof of payment, and the provider's API usage record.

## A. Automated checks (run before every push)

| # | Command | Expected | Covers |
|---|---|---|---|
| A1 | `python tests.py` | `ALL OK` ... `MERGE+AGENT OK`, `FOCUS+PREP OK` | guardrails, agent, endpoints, onboarding, nudge, schedule, excuses, reminders |
| A2 | `python test_mcp.py` | `MCP E2E OK` | all 16 MCP tools over stdio, bad input, server stays up |
| A3 | `cd frontend && npx tsc --noEmit` | no output | frontend types |
| A4 | `cd frontend && npx next build` | build succeeds | production bundle |
| A5 | `python verify.py` | `VERIFY OK` (~1 min) | exhaustive safety invariants, ~5.7M cases |
| A6 | `cd frontend && npm run test:fsm` | `FSM OK (15 checks)` | rep counting, valgus/lag debounce, over-cap, jitter, front-view standing calibration, off-frame leg guard |
| A7 | `python parity.py` | `PARITY OK` (3456 cases) | offline browser agent makes the same safety decisions as server.py |
| A8 | `python smoke_ui.py` (after `npm run build`) | `UI SMOKE OK` (86 checks) | every page renders its key content in real Chrome at 1366 and 1280 wide, no error screen, backend wired; screenshots in `smoke_out/` to look at |

| A9 | `python agent_live_check.py` (needs `GEMINI_API_KEY` in the environment) | `LIVE AGENT OK` | the real LLM paths: session agent, red-team, care agent, PDF extraction; costs ~5 model calls |

**Before every merge:** `git pull` first, run A1–A8, then look at the `smoke_out/` screenshots. Content is tested; looks are not.

Before a demo: `python seed_demo.py` so the dashboard and `/clinician` show a real 10-day story.

## B. Manual rehearsal (two people, real laptop, real camera)

1. `python server.py` and `cd frontend && npm run dev`. Open http://localhost:3000.
2. Onboarding: upload `samples/Simulated_ACL_Week4_Discharge.pdf`. Expect week 4, left side, 45 deg cap, 3 exercises.
3. Today page (home): set daily time and habit, Save. Card shows status and session length.
4. Train: live camera, mini squat, front view, whole body in frame. Stand straight for 1 s first (status reads "Calibrated: N° standing offset removed"), then do 2 clean reps and 1 valgus rep. Step out of frame once: expect "Step back", no rep and no over-cap. Expect fish turns yellow and the voice cue.
5. Submit with pain 2. Expect PROGRESS or DOWNGRADE, agent log, fish reads feedback.
6. Submit again with pain 8. Expect PAUSE, 0 reps, fish turns red. Today card then says Rest day.
7. Excuses on a non-paused patient: "No time" gives a mini session (Train page header reads "Mini session · 1 set of N"); "It hurts" always gives rest.
8. Nudge: with `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` set, message arrives on the phone.
9. Clinician page (`/clinician`) after `python seed_demo.py`: Mei and Sam flagged, Alex not; "Show agent decisions" lists the guardrail log.
9b. No camera? Train page: **Simulated Pose** + "Inject fault" runs the whole flow.
9c. MCP in Claude Desktop or Claude Code: ask "Which patients need attention and why?" (uses `at_risk_patients`), then "Why was Alex paused?" (uses `recent_decisions`).
10. Backup: if the camera fails, use Load Local Video with the demo videos.
11. Turn off Wi-Fi and repeat steps 3-6: everything except Gemini and Telegram must still work.

## C. Submission status (updated 16 Dec 2026)

| Item | Owner | Status |
|---|---|---|
| Demo video (3 min) for the submission | Yang JiaHui (Jacky) records, team edits | **done** — public YouTube link: https://youtu.be/3GuojbiyOPQ |
| Synthetic-rig angle check (15 static poses, no human data) | Yang JiaHui (Jacky) | **done** — MAE 3.98°, max 6.63°, reported as synthetic ground truth in the pitch deck (slide 11) |
| Human smartphone-goniometer MAE study | after the competition (pilot) | **not done** — no human goniometer values are claimed; the deck states the protocol as next, not completed |
| Clinical check of caps and thresholds (15 deg lag, 0.07 valgus, phase table) | after the competition (pilot) | planned; clinician sign-off pending |
| Telegram bot token for the live nudge demo (env var only, never commit) | Yeo Jin Hong | done |
| Presentation slides (15 slides, English) | Stephanie, Yeo Jin Hong | **done** — PDF and editable PPTX in `submission/` |
| Exercise demo clips for the on-site camera backup | Yang JiaHui (Jacky) | prepared locally for the 20 Dec on-site backup; not required for the online form and not bundled in this repository |
| Browser demo on GitHub Pages | team | **live** — https://genie-linkpilot-xmum.github.io/GENE-Link/ (static patient flow; backend-dependent pages need the full app) |

## D. Files to submit (typical; adjust to the official list)

- Source: GitHub repo link (or zip of `main` after the PR merges). No `node_modules`, `.next`, `*.db`, `.env`.
- Presentation slides: `submission/KinePilot_Roadshow.pdf` (final) and `submission/KinePilot_Roadshow.pptx`.
- README: what it is, how to run, safety disclaimer (present).
- Demo video (2-3 min), shot list (run `python seed_demo.py` first; screen record only the browser, not OBS):
  1. Today page: Alex's streak, ROM chart "never above the safe cap" (15 s).
  2. My record: upload `samples/Simulated_ACL_Week4_Discharge.pdf`, show week 4 / left / 45° cap (20 s).
  3. Train, live camera, front view, whole body in frame: stand 1 s (calibration message), 2 clean mini squats, 1 valgus rep with the yellow cue (40 s).
  4. Finish with pain 8: PAUSE, 0 reps, red fish; Today card says Rest day (20 s).
  5. Today: "No time" on a non-paused patient, then Train header "Mini session · 1 set of N" (20 s).
  6. Clinician: Mei and Sam flagged, Alex not; open the decision log (20 s).
  7. Optional: MCP question "Which patients need attention and why?" in Claude (15 s).
- Presentation slides: concept, problem statement, solution, safety design (the LLM never sets a number), validation, limitations, team.
- Validation evidence: synthetic-rig MAE (labelled as such), test commands and outputs in this checklist and `SUBMISSION.md`; the human goniometer study is still open and is not claimed.
- Disclaimer on every artifact: prototype, simulated data only, not medical advice.
