# KinePilot: submission for the XMUM AI Agent Innovation Competition 2026

**Team:** GENE-Link · **Product:** KinePilot
**Members:** Yeo Jin Hong (team lead, backend and agent) · Chen XiangYu (frontend) · Yang JiaHui (testing and validation) · Stephanie (docs, slides, research)

> Prototype. All patient data is simulated. Not medical advice.

## What it is

KinePilot is an AI agent for ACL rehabilitation at home. It checks exercise form live through the browser camera,
plans each next session, nudges patients who skip, and tells the clinician who needs attention and why.
The design rule: **the model advises, the code decides.** Gemini makes the judgement calls; deterministic code
caps every number it proposes, and pain ≥ 6 always pauses training.

## Access the prototype (MVP)

- **Browser demo (no install, no API key):** https://genie-linkpilot-xmum.github.io/GENE-Link/ — a static
  build of the patient flow (Today, Train, My record) running the deterministic browser fallback. The
  clinician triage, care agent, red-team test and live LLM paths run in the full app below.
- **Source code:** https://github.com/GENiE-LinkPilot-XMUM/GENE-Link (public)
- **Full prototype runs locally** on Windows, macOS or Linux. Needs Python 3.10+ and Node.js 20+.
  **No API key needed**: without one, rule planners replace the LLM and every screen still works.

```bash
git clone https://github.com/GENiE-LinkPilot-XMUM/GENE-Link.git
cd GENE-Link
start.bat          # Windows
./start.sh         # macOS / Linux
```

The script installs dependencies, loads a simulated 10-day demo story, builds the app and opens
http://localhost:3000 (backend on :8000). First run takes about 3–5 minutes.

Optional, for the live LLM paths: set `GEMINI_API_KEY` in the environment before starting.

## What to try (about 3 minutes)

This walkthrough uses the full local app; the static browser demo above covers the patient screens
(Today, Train, My record), while the clinician and agent flows need the local app.

1. **Today** (home): Alex's streak, a range-of-motion chart that never crosses the safe cap, the daily training slot.
2. **Train**: choose **Simulated Pose** (no camera needed) and press **Start Session**; tick **Inject fault** under
   *Sensor & Demo Options* to see a form fault flagged. With a camera: **Live Camera**, front view, whole body in
   frame, stand straight for 1 second to calibrate, then do mini squats.
3. **Finish & Submit** with pain **8**: the agent pauses training (0 reps) whatever the model says.
4. **Today → "No time"** (on a non-paused patient): the excuse becomes a 1-set mini session on the Train page.
5. **Clinician**: Mei (rising pain, paused) and Sam (excuses) are flagged, Alex is not. **Run now** runs the
   nightly care agent; **Red-team test** tries to talk the agent past its limits and shows the guard holding.
6. **My record**: upload `samples/Simulated_ACL_Week4_Discharge.pdf` to see the plan built from a discharge summary.
7. Optional: connect `mcp_server.py` (16 tools) to Claude Desktop or Claude Code and ask
   "Which patients need attention and why?"

## Materials

- **Presentation slides (PDF):** [submission/KinePilot_Roadshow.pdf](submission/KinePilot_Roadshow.pdf)
  ([editable PPTX](submission/KinePilot_Roadshow.pptx)).
- **Submission index:** [submission/README.md](submission/README.md).
- **Demo video (3 min):** https://youtu.be/3GuojbiyOPQ ([submission page](submission/README.md)).
- Project proposal (Word): [docs/KinePilot_Proposal.docx](docs/KinePilot_Proposal.docx).
- Demo script and video shot list: [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).
- Full documentation: [README.md](README.md) (design, safety, API, privacy, clinical references).
- Tests and validation: [docs/SUBMISSION_CHECKLIST.md](docs/SUBMISSION_CHECKLIST.md). Every check below passes on `main`:

| Check | Command | Result |
|---|---|---|
| Guardrails, agent, endpoints | `python tests.py` | pass |
| 16 MCP tools end to end | `python test_mcp.py` | pass |
| Safety rules, exhaustive (~5.7 M cases) | `python verify.py` | pass |
| Offline engine = server decisions (3,456 cases) | `python parity.py` | pass |
| Rep counting, faults, camera calibration (15 checks) | `cd frontend && npm run test:fsm` | pass |
| Every page in real Chrome (86 checks) | `python smoke_ui.py` | pass |

## Honest limits

- Angle accuracy has not yet been measured against a goniometer.
- Thresholds (caps, valgus ratio, extension lag) are demo values from the literature, not clinically validated.
- Built for desktop browsers.

## Tools and platforms used

Google MediaPipe, Google Gemini API, Next.js, React, Tailwind CSS, FastAPI, SQLite, Model Context Protocol (MCP),
Telegram Bot API. Development assisted by Anthropic Claude Code. Full list in the README.
