# KinePilot — competition submission

Team GENE-Link · XMUM AI Agent Innovation Competition 2026

Everything for judging is in this one repository:

| # | Item | Where |
|---|---|---|
| 1 | **Slides** (14-slide pitch deck) | [KinePilot_pitch_deck.pdf](KinePilot_pitch_deck.pdf) · [PowerPoint](KinePilot_pitch_deck.pptx) |
| 2 | **Source code** | This repository. Web app: [`frontend/`](../frontend). Agent, guardrails and API: [`server.py`](../server.py), [`train.py`](../train.py), [`mcp_server.py`](../mcp_server.py). Run it: [Quick start for judges](../README.md#quick-start-for-judges-one-command) |
| 3 | **Demo video** (3 min) | https://youtu.be/3GuojbiyOPQ |
| 4 | **Live deployment** | https://genie-linkpilot-xmum.github.io/GENE-Link/ |

## 3. Demo video

[![Watch the 3-minute KinePilot demo on YouTube](../docs/screenshots/demo-cover.jpg)](https://youtu.be/3GuojbiyOPQ)

**Watch on YouTube:** https://youtu.be/3GuojbiyOPQ (3:00)

What the film shows, in order:

1. **Plan**: the agent reads a simulated discharge summary; this week's safe angle comes from code, not the model.
2. **Train**: the camera counts every rep live on the device and flags extension lag and knee valgus on the rep.
3. **Guard**: each rep is matched to the patient's own reference rep; pain ≥ 6 always pauses training.
4. **Excuses**: "No time" becomes one short set; "It hurts" becomes rest.
5. **Adapt**: the next session is planned inside hard limits.
6. **Clinician**: the care agent reviews every patient; a red-team message cannot push the limits.
7. **Tested**: 5.7 M guard cases, 3,456 parity checks, 86 UI checks, 16 MCP tools.

## 4. Live deployment

https://genie-linkpilot-xmum.github.io/GENE-Link/ is the web app from `frontend/`, served by GitHub Pages. It runs in the browser with simulated data:

- **Today**: the patient dashboard, ROM trend and safe cap.
- **Train**: the live form check. Use *Live Camera* (pose runs on the device; video never leaves the browser) or *Simulated Pose* with no camera.

The agent features (clinician triage, nightly care agent, red-team test, discharge-PDF parsing, next-session
planning) need the Python backend, which is not hosted. Run the full app locally with one command:
[Quick start for judges](../README.md#quick-start-for-judges-one-command).

## Links

- Slides: [PDF](KinePilot_pitch_deck.pdf) · [PowerPoint](KinePilot_pitch_deck.pptx)
- Demo video: https://youtu.be/3GuojbiyOPQ
- Live deployment: https://genie-linkpilot-xmum.github.io/GENE-Link/
- Source code: https://github.com/GENiE-LinkPilot-XMUM/GENE-Link
- Submission summary: [SUBMISSION.md](../SUBMISSION.md)
- Full documentation: [README.md](../README.md)
- Project proposal: [docs/KinePilot_Proposal.docx](../docs/KinePilot_Proposal.docx)
- Demo script and shot list: [docs/DEMO_SCRIPT.md](../docs/DEMO_SCRIPT.md)
- Tests and validation: [docs/SUBMISSION_CHECKLIST.md](../docs/SUBMISSION_CHECKLIST.md)
- Deployment notes: [docs/DEPLOY.md](../docs/DEPLOY.md)

> Prototype. All patient data is simulated. Not medical advice.
