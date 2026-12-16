# KinePilot — submission materials

Team GENE-Link · XMUM AI Agent Innovation Competition 2026

> **Prototype. All patient data is simulated. Not medical advice.**

KinePilot is an AI agent for ACL rehabilitation at home. It reads the discharge summary, plans the next
session inside code-owned safety caps, watches every rep through the browser camera, turns excuses into
the smallest safe action, and tells the clinician who needs attention and why. The design rule is
**the model advises, the code decides.**

## Official submission materials

| Required material | File / access |
|---|---|
| **Presentation slides** | [KinePilot_Roadshow.pdf](KinePilot_Roadshow.pdf) (final, 15 slides) · [editable PPTX](KinePilot_Roadshow.pptx) |
| **AI Agent prototype (MVP)** | [Browser demo](https://genie-linkpilot-xmum.github.io/GENE-Link/) · [source code](https://github.com/GENiE-LinkPilot-XMUM/GENE-Link) · [local run instructions](../SUBMISSION.md#access-the-prototype-mvp) |
| **Project proposal (Word, optional)** | [KinePilot_Proposal.docx](../docs/KinePilot_Proposal.docx) |

## Access the prototype

- **Browser demo, no install:** https://genie-linkpilot-xmum.github.io/GENE-Link/ — the patient flow
  (Today, Train, My record) with the deterministic browser fallback. No backend or API key is involved.
  The clinician triage, care agent, red-team test and live LLM paths need the full app.
- **Full app locally:** clone the repository and run `start.bat` (Windows) or `sh start.sh`
  (macOS / Linux). Needs Python 3.10+ and Node.js 20+; no API key is required. It opens at
  http://localhost:3000. Optional: set `GEMINI_API_KEY` for the live agent paths.
- **Already recorded walkthrough:** the 3-minute demo video below.

## Demo video (3 min)

[![KinePilot demo video, 3 min](https://img.youtube.com/vi/3GuojbiyOPQ/hqdefault.jpg)](https://youtu.be/3GuojbiyOPQ)

**Watch on YouTube:** https://youtu.be/3GuojbiyOPQ (3:00)

What the film shows, in order:

1. **Plan**: the agent reads a simulated discharge summary; this week's safe angle comes from code, not the model.
2. **Train**: the camera counts every rep live on the device and flags extension lag and knee valgus on the rep.
3. **Guard**: each rep is matched to the patient's own reference rep; pain ≥ 6 always pauses training.
4. **Excuses**: "No time" becomes one short set; "It hurts" becomes rest.
5. **Adapt**: the next session is planned inside hard limits.
6. **Clinician**: the care agent reviews every patient; a red-team message cannot push the limits.
7. **Tested**: 5.7 M guard cases, 3,456 parity checks, 86 UI checks, 16 MCP tools.

## More details

- One-page submission summary: [SUBMISSION.md](../SUBMISSION.md)
- Full documentation: [README.md](../README.md) (design, safety, API, privacy, clinical references, tools disclosure)
- Demo script and shot list: [docs/DEMO_SCRIPT.md](../docs/DEMO_SCRIPT.md)
- Tests and validation: [docs/SUBMISSION_CHECKLIST.md](../docs/SUBMISSION_CHECKLIST.md)
- Deployment notes (English): [docs/DEPLOY.md](../docs/DEPLOY.md)

All patient records, discharge PDFs and demo data are simulated; no personal, non-public or confidential information is included.
