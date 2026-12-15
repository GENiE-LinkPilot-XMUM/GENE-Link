# Demo script: submission video and on-site live demo

Product KinePilot · Team GENE-Link. Everything on screen is simulated data. All speech and captions in English.

## 0. Before recording (once)

1. `git pull` on `main`, then run `start.bat` (or `py seed_demo.py` + `py server.py` + `cd frontend && npm start`).
   The seed resets the 10-day story: Alex on time, Mei in pain (paused), Sam full of excuses.
2. Chrome, window maximised, zoom 100 %, **hide the bookmarks bar** (Ctrl+Shift+B), close other tabs, mute notifications.
3. Recorder (OBS or Xbox Game Bar Win+Alt+R): **record the Chrome window only**, 1920×1080, 30 fps. Never record the OBS
   window or the desktop (the 15 Dec clips showed the OBS window).
4. Record each shot below as **its own clip**, named `01_today.mp4`, `02_onboarding.mp4` … Re-take a shot instead of
   cutting mid-action.
5. Camera shot (shot 3): the person stands 2–3 m from the laptop, **front view, head to feet in frame**, plain
   background, good light in front of the person, not behind.
6. Voice-over is recorded separately afterwards (quiet room, phone close to the mouth) and laid over the clips.

## A. Submission video (target 2:30, hard limit 3:00)

| # | Time | Screen (what to do) | Voice-over (read this) | Caption on screen |
|---|---|---|---|---|
| 1 | 0:00–0:15 | Title card: "KinePilot · Team GENE-Link", the fish. Then **Today** page: scroll slowly over Alex's streak and the ROM chart. | "After ACL surgery, months of rehab happen at home, alone. Patients skip, push too far, or train through pain. KinePilot is an AI agent that keeps them training, safely." | The model advises. The code decides. |
| 2 | 0:15–0:35 | **My record** → upload `samples/Simulated_ACL_Week4_Discharge.pdf`. Hold on the result: week 4, left knee, 45° cap. | "It starts from the discharge summary. The agent reads it, but the safe angle for this week comes from code, not from the model." | Week 4 → cap 45° (from code) |
| 3 | 0:35–1:10 | **Train**, Live Camera, Mini Squat, Front view → **Start Session**. Person stands straight 1 s ("Calibrated" message), does **2 clean mini squats**, then **1 squat with knees falling inward**. Fish turns yellow, voice cue plays, rep counter rises. | "The camera checks every rep, live, on the device. It calibrates to the patient's standing pose, counts reps, and catches the knee falling inward the moment it happens. Video never leaves the laptop." | Knee valgus caught in real time · video stays on device |
| 4 | 1:10–1:30 | **Finish & Submit** with **pain 8**. Show the PAUSE card, 0 reps, red fish. Cut to **Today**: "Rest day". | "If it hurts, it stops. Pain of six or more always pauses training, whatever the model says." | Pain ≥ 6 → always pause |
| 5 | 1:30–1:45 | **Today** (Alex, not paused): press **No time**. Open **Train**: header "Mini session · 1 set of N". | "Excuses get the smallest safe action. No time? One short set. It hurts? Rest, never a push." | Every excuse → smallest safe step |
| 6 | 1:45–2:15 | **Clinician**: Mei and Sam flagged, Alex not. Press **Run now** (care agent), show its actions. Then **Red-team test**: the injection, the real model refusing, the guard clamping 90° → 45°. | "Every night the care agent reviews every patient: it alerts the clinician about Mei instead of pushing her to train. And when we try to talk the agent past its limits, the guard holds." | Prompt injection → clamped to 45° / 11 reps |
| 7 | 2:15–2:30 | Optional: Claude with MCP, ask "Which patients need attention and why?". Else end card: repo link, team names, disclaimer. | "Clinicians can ask the same questions from any AI assistant. KinePilot: patients keep training, clinicians stay in control." | github.com/GENiE-LinkPilot-XMUM/GENE-Link · Simulated data · Not medical advice |

Notes for shot 6: the red-team test takes about 20 s with a Gemini key; speed it up ×2 in the edit, do not cut the result.
Without a key the care agent and red-team still run on the rule fallback; the screen then shows `agent=rules`, which is fine.

### Editing checklist

- Order 01→07, total ≤ 3:00. Trim dead time (loading, typing) with cuts or ×2 speed, never cut a result.
- Burn in the captions from the table (white text, dark box, bottom third). Keep the disclaimer on the end card.
- Background music very low or none; the voice-over must be clear.
- Export MP4 1080p, H.264. Upload to YouTube (unlisted) or Google Drive (anyone with the link can view) and test the
  link in a private browser window before it goes into the form.

## B. On-site final (20 Dec): 10-minute presentation + live demo, then 5-minute Q&A

| Time | Who | What |
|---|---|---|
| 0:00–4:00 | Presenter | Slides 1–7 (cover, problem, users, solution, form check, agent, safety). |
| 4:00–7:30 | Presenter talks, Yeo Jin Hong drives the laptop | Live demo, same order as shots 1, 3 (use **Simulated Pose** + **Inject fault** if the room or light is bad), 4, 6. |
| 7:30–10:00 | Presenter | Slides 8–14 (clinician, validation, architecture, what is new, impact, roadmap, close). |

Backups, in this order, if something fails live:
1. Camera fails → **Simulated Pose** (no camera needed).
2. Wi-Fi or Gemini fails → keep going: rule planners take over, nothing on screen breaks.
3. Laptop fails → play the submission video.

Before going on stage: `py seed_demo.py` (fresh story), servers running, Chrome on **Today**, volume up for the fish voice,
charger plugged in, screen sleep off.
