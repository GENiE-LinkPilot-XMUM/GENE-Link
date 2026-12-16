# Handover — what changed and what is left

Branch base: `dev-cxy` as delivered on 2026-12-12.
Every change below is additive or a documented behaviour change; the existing guardrail design was
not rewritten.

---

## 1. Backend (`server.py`)

### New: `POST /api/onboarding` — real discharge-summary parsing

Before: the frontend faked this with a regex over the *file name* (`runMockOnboarding`) because the
endpoint did not exist.

Now, three layers, in this order:

1. `pypdf` extracts the text of the uploaded PDF (in memory only, never written to disk)
2. with `GEMINI_API_KEY` set, Gemini extracts `{patient_name, post_op_week, surgical_side, graft_type,
   max_flexion_deg, contraindications}` as strict JSON (`response_mime_type="application/json"`)
3. a regex extractor fills any field the model left empty — and is the whole parser when there is no key

Then `build_profile()` **clamps** the extracted angles to the phase table, exactly like `guard()` clamps
the agent: a document can narrow the window, never widen it. The response carries `parser: "llm" | "regex"`
and the UI shows it (`parsed server-side (regex)`).

`make_mock_pdf.py` generates synthetic discharge summaries so nothing real is ever uploaded:

```bash
python make_mock_pdf.py --week 4 --side L --flex 60   # -> data/Simulated_ACL_Week4_Left.pdf
```

### New: reference-rep templates

| Endpoint | Body / query | Returns |
|---|---|---|
| `POST /api/reference` | `{exercise, view, label, points: [[phase 0..1, angle], ...], peak, duration_sec}` | `{ok, id, created_at}` |
| `GET /api/reference?exercise=mini_squat` | – | latest template, or `{source: "none"}` |

Stored in SQLite as a normalised angle curve (25–200 points). No video, no keypoints of the face.

### New: `POST /api/nudge/demo`

Builds the message from the real streak and the current plan, then sends it through Telegram or SMTP
**when configured**. When it is not configured it returns `delivered: false` plus the reason — the UI
prints "Not delivered: …" instead of pretending. `GET /api/health` reports both.

### Changed: exercise ids are canonical now

`EXERCISES` is keyed by `slr | mini_squat | seated_flexion`. Legacy ids (`heel_slide`, `sit_to_stand`)
are still accepted everywhere and normalised at the boundary, so the old frontend keeps working and the
422-then-retry dance in `api.ts` no longer triggers. `seated_flexion` has `min_week = 2` (per
`docs/TEAM_ALIGNMENT.md`).

### Changed: `extension_lag_events` drives the decision

It was sent by the frontend and silently dropped by Pydantic. Now `Report` has the field and
`decide()` downgrades when `extension_lag_events >= 3`, which is what makes the SLR exercise
meaningful. `clinician_report()` reports it.

### Changed: reference score is a soft signal

`Report` accepts `template_score`, `template_worst_phase_pct`, `template_delta_deg`, `template_reps`.
`decide()` adds one branch — `template_score < 60` with at least one scored rep → `downgrade`. It sits
**after** every safety rule, so pain ≥ 6 or over-limit still wins (covered by a test).

### Changed: `/` no longer serves the Chinese legacy UI

`python server.py` is the API; `/` returns an English notice with links to `/docs` and `/api/health`.
The old UI is still reachable at `/legacy/` (and `SERVE_LEGACY_UI=1` makes `/` redirect there).
Reason: the competition requires the demo to be in English, and the legacy page is Chinese.

### Added

- `GET /api/health` — `{ok, agent: "llm"|"rules", telegram: bool}`
- `CORS` middleware (needed if the frontend ever calls the API cross-origin)
- `phase()` now also returns `max_slr_deg`, `phase_label`, `week`
- `requirements.txt`

---

## 2. Frontend

### New: rep tracing in `RehabCameraCanvas.tsx`

Every recording frame contributes `{t, angle}` to a ring buffer; on `repCompleted` the buffer slice for
that rep is emitted as `RepCapture {index, durationSec, peak, trace[{phase, angle}]}` through a new
`onRepCaptured` prop. Phase is normalised to 0..1 over the rep.

### New: `lib/templateMatch.ts`

```
resample (25 points) -> subtract each curve's minimum -> banded DTW -> score
score = 100 - 5 * meanAbsoluteError - 1.5 * |peak gap|     (clamped 0..100)
```

Rationale for each step is in the file header. The amplitude term exists because DTW alone lets a
half-depth rep "cheat" by matching only the low-angle parts of the reference:

| case | score |
|---|---|
| identical curve | 100 |
| peak 4° short | 83 |
| half depth | 12 |
| same shape, 60 % slower | 100 (tempo is absorbed) |
| flat / no movement | 0 |

`DTW_STEP_PENALTY` discourages degenerate warping. These numbers are unit-checked (see §4).

### Changed: accuracy pass (why tracking felt slightly off)

1. **Model**: the app used `pose_landmarker_lite.task`. It now loads `pose_landmarker_full.task` and
   falls back to lite, then to the CPU delegate. The HUD shows which one is active (`full / GPU`).
2. **Capture resolution**: `getUserMedia` asked for 640×480; it now asks for 1280×720 @30 fps. Landmark
   precision scales with pixels, and this is the cheapest accuracy win available.
3. **Estimator per view**: sagittal (side) views now use the **2D image-plane angle**; the world-landmark
   z used before is guessed from a single camera and is the main source of knee-angle noise. Front views
   keep the 3D estimate (flexion happens towards the camera there). The HUD says `2D angle` or `3D angle`.
   The 2D calculation rescales x by the frame aspect ratio — verified numerically to 0.000° against
   synthetic poses at 0/15/30/45/60/75/90/100°; ignoring the aspect ratio costs ~8° on a 4:3 frame.
4. **Confidence gate**: frames with mean joint visibility < 0.45 are still drawn but can no longer advance
   the rep state machine, so an occluded leg cannot invent reps.

### Changed: overlay weights

Line widths are now derived from the frame width (`k = W / 640`) instead of fixed pixels, so a 1280×720
feed looks the same on screen as a 640×480 one. Measured chain ≈9·k px with a dark halo behind it (reads
on light clothing), joints ≈9·k, ghost skeleton ≈4·k, angle chips scale with the font. Pulled back
camera positions were making the skeleton disappear.

### Changed: camera is opt-in

`getUserMedia` used to run on mount, so the camera light came on just by opening the page. Now:

- the camera starts **off**; the stage shows "Camera is off / Enable camera" with a one-line privacy note
- `Enable camera` / `Stop camera` sits in the source toolbar
- `Start Session` stays disabled until a source is actually live (camera running, preset loaded, or
  synthetic) — the page gets this through a new `onSourceReady` callback
- switching source or stopping releases the tracks

### Changed: full-body skeleton overlay

`drawOverlay` used to stroke only hip-knee-ankle (plus shoulder for SLR). MediaPipe returns **33**
landmarks; the other 30 were computed and thrown away, which made the demo look like a three-point
tracker. Now the whole body is drawn as a dim ghost (`BODY_CONNECTIONS`, face landmarks 0–10 skipped)
with the measured chain on top in the strong colour, and the HUD pill reports
`33 pts tracked` / `no pose detected` / `simulated pose`. Verified visually only in the "no pose"
and synthetic states here — there is no camera in this environment, so confirm with a person in frame.

### New: `components/ReferenceMatchCard.tsx`

Shows the recorded reference, the last rep's score, the shape gap and peak gap, the phase of the biggest
deviation, tempo, and a curve plot (grey dashed = reference, coloured = your rep).

### Changed: `/train`

- `Record reference rep` button → starts a session in reference mode; the first completed rep becomes
  the template (`POST /api/reference`), then recording stops.
- Every later rep is scored; the partial rep that is already in progress when recording starts is
  ignored (`duration < 0.5 × reference`), otherwise it shows up as a meaningless 20 %.
- `Submit to Agent` now sends `template_score`, `template_worst_phase_pct`, `template_delta_deg`,
  `template_reps`.
- Reference recording is disabled in `Simulated Pose` mode (fabricated telemetry must not become a
  standard).

### Changed: `/onboarding`

Header now shows `parsed server-side (llm|regex)` instead of `parser=live`, so the extraction layer is
visible.

### Changed: streak card

Prints the delivery failure returned by `/api/nudge/demo`.

### Changed: `lib/exercises.ts`

`source` fields no longer say "Pending Member C …"; they cite van Melick et al., BJSM 2016 and note that
a clinician must confirm the thresholds.

---

## 3. Tests

`tests.py` grew from ~30 to ~60 assertions and covers: extension lag, template score (including
"safety still wins"), legacy id normalisation, reference round-trip + validation, onboarding with a
real generated PDF (angle clamped from 60° to the 45° phase cap), a corrupt PDF with a week hint, a
document trying to widen the phase window, the nudge's honest failure, and `/` being English.

```bash
python tests.py      # ALL OK
cd frontend && npx tsc --noEmit   # clean
pnpm build                        # builds
```

---

## 4. Verification performed here

- `tests.py` → `ALL OK`
- `tsc --noEmit` → 0 errors; `next build` → 7 routes, no errors
- headless Chrome against the production build:
  - onboarding: uploaded a generated PDF → `Wk 4 · Left · 45° · 45°`, `parsed server-side (regex)`,
    three plan items, two extracted contraindications
  - train (Simulated Pose, 12 s): template seeded → reps scored `62 % · 64 % · 64 %`, partial rep dropped,
    curve plot rendered, "peak 11° below reference" explained
  - dashboard: `Trigger Telegram Reminder` → real message + `delivered: false` with the missing-env reason
- matching algorithm unit-checked against synthetic curves (table above)

Screenshots: `../shots/final-onboarding.png`, `train-reference.png`, `final-dashboard.png`.

---

### Packaging note

`KinePilot-vs-baseline.patch` carries text changes only. It cannot transport
`frontend/public/vendor/pose_landmarker_full.task` (9 MB binary), so either use the zip, or fetch it:

```
curl -L -o frontend/public/vendor/pose_landmarker_full.task \
  https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task
```

Without that file the app still runs — it falls back to the bundled lite model.

## 5. Still to do (not code)

| # | Owner | Item |
|---|---|---|
| 1 | Yang | set `GEMINI_API_KEY` and confirm `GET /api/health` returns `agent: "llm"`; then run one onboarding upload and one session to see `agent_mode: "llm"` (the LLM paths are the only ones not exercised here — no key in this environment) |
| 2 | Chen | record the three demo clips into `frontend/public/demo-videos/` (`slr_demo.mp4`, `mini_squat_valgus.mp4`, `seated_flexion.mp4`) — the Preset Video mode currently 404s |
| 3 | Chen | make the “reference rep” recorded from the *preset video* the shipped default, so the demo works without a live performer |
| 4 | C | sign off the phase caps / threshold table and replace the citation with the exact page reference |
| 5 | All | goniometer MAE experiment + 5 testers; put the chart in the slides |
| 6 | Yang | hide Mock mode and Simulated Pose in the demo build (or gate behind `?demo=0`) |
| 8 | Yang | re-check accuracy on a real camera now that the full model + 2D side view are in: stand sideways, hold a phone goniometer against the knee, compare the HUD angle |
| 7 | All | decide the submission URL: Next app on Vercel + FastAPI on Render/Railway, or run both locally on the judging laptop |

## 6. Known limits

- The reference template is recorded *by the team*, not derived from a clinician's video. The pitch
  should say "reference rep" not "standard clinical video" until C supplies one.
- `MAX_REPS`/phase values remain prototype numbers.
- SQLite is fine for a demo, not for a deployment; `/api/templates` keeps only the latest per exercise.
- The Gemini paths fail closed: any exception falls back to the deterministic rule agent, and
  `agent_mode` in the response tells you which ran.
