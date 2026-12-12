# KinePilot — Team Alignment Specification (Members A / B / C)

> **Purpose:** Single source of truth for Frontend/Edge CV (**Member A**), FastAPI + LangGraph Agent (**Member B**), and Clinical Rules / QA / Pitch (**Member C**).
> **Deadline:** Dec 16, 2026 (single final submission).
> **Disclaimer:** Prototype only · Simulated records & volunteers only · Not medical advice.

---

## 1. Unified Exercise IDs & Legacy Compatibility

All three roles should converge on the 3 canonical exercise IDs below. While Member B migrates `server.py` to LangGraph, the new Next.js frontend (`frontend/`) automatically handles legacy fallback (`heel_slide` / `sit_to_stand`) so existing endpoints never break.

| Canonical ID (Target) | Display Name (English UI) | Legacy `server.py` ID | Min Post-Op Week | Recommended Camera View | Primary Tracked Metric | Fault Trigger (Auto-Capture 1–2 Keyframes) |
|---|---|---|---|---|---|---|
| `slr` | Straight Leg Raise (SLR) | `heel_slide` | Week 0 | Side | 3D Hip Elevation (`shoulder-hip-knee`) | **Extension Lag**: knee flexion `> 15°` during lift (`≥ 180 ms`) |
| `mini_squat` | Mini Squat (Valgus Guard) | `mini_squat` | Week 0 | Front | 3D Knee Flexion (`hip-knee-ankle`) | **Knee Valgus**: medial knee offset ratio `> 0.07` (`≥ 150 ms`) |
| `seated_flexion` | Seated Knee Flexion | `sit_to_stand` | Week 2 | Side | 3D Knee Flexion (`hip-knee-ankle`) | **Over-Limit**: knee flexion `> phase cap` |

---

## 2. Member A ↔ Member B: REST API Contract

- **Local Dev Proxy:** `frontend/next.config.ts` proxies `/api/*` → `http://127.0.0.1:8000/api/*` (override via `NEXT_PUBLIC_API_ORIGIN`).
- **CORS Recommendation:** Enable `CORSMiddleware` on FastAPI for `http://localhost:3000` in case frontend connects directly during deployment.

### 2.1 Existing `server.py` Endpoints (Retained & Extended)

| Method & Path | Status | Contract Notes |
|---|---|---|
| `GET /api/plan?week=4` | Retained | Returns `{ "max_flexion_deg": 45, "target_reps": 10 }`. |
| `GET /api/exercises` | Retained | Update `EXERCISES` whitelist to accept `slr`, `mini_squat`, `seated_flexion` (optionally keep legacy aliases). |
| `GET /api/next?patient_id=mock_user_01&week=4` | Retained | Returns `{ "source", "exercise", "action", "max_flexion_deg", "target_reps", "question" }`. |
| `GET /api/history?patient_id=mock_user_01` | Retained | Returns recent sessions array. Optional additions: `exercise`, `cap_flex`, `extension_lag`. |
| `GET /api/decisions?patient_id=mock_user_01` | Retained | Returns recent decision audit logs (`rules`, `proposal`, `final`, `log`). |
| `POST /api/agent/analyze` | **Extended (backward-compatible)** | Accepts all existing `Report` fields **plus optional** `extension_lag_events: int = 0`. Returns existing fields (`safety_alert`, `next_session_action`, `updated_max_flexion`, `updated_target_reps`, `next_exercise`, `reason`, `coaching_feedback`, `agent_mode`, `agent_log`, `question`, `clinician_report`). |

#### `POST /api/agent/analyze` Request Example
```json
{
  "patient_id": "mock_user_01",
  "exercise": "slr",
  "week": 4,
  "target_reps": 10,
  "completed_reps": 9,
  "max_flexion_deg": 41,
  "cap_flexion_deg": 45,
  "over_limit_events": 0,
  "knee_valgus_events": 0,
  "extension_lag_events": 2,
  "avg_hold_sec": 1.6,
  "pain_score": 2,
  "error_keyframes": ["data:image/jpeg;base64,..."],
  "last_answer": "Mild tightness only on the first 2 reps."
}
```
> **Deterministic Guardrail Rule (Mandatory):** If `pain_score >= 6` OR `over_limit_events >= 3`, backend must enforce `next_session_action = "pause"`, `safety_alert = true`, `updated_target_reps = 0`, overriding any LLM proposal.

---

### 2.2 New Endpoints for LangGraph Workflow & Proactive Nudge

#### 1) `POST /api/onboarding` — Discharge Record PDF Parser & Weekly Plan Generator
- **Request:** `multipart/form-data` with `file` (PDF) and optional `post_op_week_hint` (string/int).
- **Response (`200 OK`):**
```json
{
  "patient_id": "mock_user_01",
  "patient_name": "Alex Tan (Simulated)",
  "post_op_week": 4,
  "graft_type": "Hamstring Autograft (Left ACL-R)",
  "surgical_side": "L",
  "max_flexion_deg": 45,
  "max_slr_deg": 45,
  "contraindications": [
    "Knee flexion strictly capped at 45 deg for Weeks 3-4",
    "Stop progression if VAS pain >= 6/10"
  ],
  "clinician_notes": "Simulated discharge summary only.",
  "weekly_plan": [
    {
      "exercise": "slr",
      "target_reps": 10,
      "max_angle_deg": 45,
      "sets": 2,
      "frequency": "Daily",
      "focus": "Zero extension lag (< 15 deg knee bend)"
    }
  ],
  "source_document": "Simulated_ACL_Week4_Discharge.pdf"
}
```

#### 2) `GET /api/dashboard?patient_id=mock_user_01` *(Optional Unified Endpoint)*
- If Member B implements this endpoint, frontend loads the entire dashboard in 1 request (returning `profile`, `nextPlan`, `history`, `decisions`, `streakDays`, `weeklyGoalDays`, `streakCalendar`).
- If not yet implemented (`404`), frontend **automatically composes** `/api/next` + `/api/history` + `/api/decisions` with zero errors.

#### 3) `POST /api/nudge/demo` — Duolingo-Style Inactivity Reminder Demo Trigger
- **Request:**
```json
{
  "patient_id": "mock_user_01",
  "channel": "telegram"
}
```
  *(where `channel` is `"telegram"` or `"email"`)*
- **Response (`200 OK`):**
```json
{
  "ok": true,
  "channel": "telegram",
  "recipient": "@kinepilot_demo_patient",
  "message": "Hi Alex! Your 5-day ACL rehab streak is at risk. Complete a gentle Mini Squat session (<= 45 deg cap) today!",
  "sent_at": "2026-12-12T10:00:00Z"
}
```

---

## 3. Member A ↔ Member C: Clinical Thresholds, Test Videos & QA (MAE)

### 3.1 Phase Safety Limits Table *(Member C to verify & attach public guideline citations)*

| Post-Op Week | Phase | Max Knee Flexion Cap | Max SLR Cap | Default Target Reps |
|---|---|---:|---:|---:|
| Weeks 0–2 | Early Protection | `30°` | `35°` | `8` |
| Weeks 3–4 | Controlled ROM | `45°` | `45°` | `10` |
| Weeks 5–6 | Neuromuscular Control | `60°` | `55°` | `10` |
| Weeks 7–8 | Progressive Loading | `75°` | `60°` | `12` |
| Week 9+ | Functional Strength | `90°` | `70°` | `12` |

### 3.2 Edge CV Biomechanical FSM Thresholds (`frontend/src/lib/exerciseFsm.ts`)

All angles are computed from **MediaPipe `world_landmarks` (3D metric coordinates)** and denoised with a **One-Euro Filter** (`minCutoff = 1.2 Hz`, `beta = 0.04`).

| Exercise | Rep Start | Rep End | Min Peak for Valid Rep | Fault Condition & Debounce |
|---|---|---|---|---|
| **SLR (`slr`)** | Elevation `≥ 15°` | Elevation `< 10°` | `≥ 28°` | Knee flexion `> 15°` while elevated `≥ 180 ms` → `extension_lag` |
| **Mini Squat (`mini_squat`)** | Flexion `≥ 15°` | Flexion `< 8°` | `≥ 20°` | Front view `valgusRatio > 0.07` for `≥ 150 ms` → `knee_valgus`; or `> cap` → `over_limit` |
| **Seated Flexion (`seated_flexion`)** | Flexion `≥ 22°` | Flexion `< 14°` | `≥ 28°` | Flexion `> cap` → `over_limit` |

> **Action for Member C:** Please confirm whether `15°` extension lag and `0.07` valgus ratio match your clinical references, and provide public ACL rehab guideline citations (e.g., MOON / Melbourne ACL Rehabilitation Guide) to replace `"Pending Member C public ACL guideline citation"` in `frontend/src/lib/exercises.ts` and `server.py`.

### 3.3 Preset Test Video Specs (Pitch Anti-Failure Backup)

Drop Member C's recorded `.mp4` (H.264, 480p–720p, 10–20 seconds each, full body visible, good lighting) into `frontend/public/demo-videos/`:

1. `slr_demo.mp4` — Side view lying supine: 2 clean reps + 1 rep with intentional knee bend (>20° extension lag).
2. `mini_squat_valgus.mp4` — Front view standing: 2 clean mini squats + 1 rep with intentional inward knee collapse (valgus).
3. `seated_flexion.mp4` — Side view seated on chair: 2 controlled reps within 45° + 1 rep intentionally exceeding the cap.

### 3.4 Goniometer MAE Validation Protocol (For the 3% Validation Rubric)

1. Open `/train` in Chrome/Edge and select **Live Camera** or **Load Local Video**.
2. Hold a target posture (e.g., 30°, 45°, 60° knee flexion or 30°, 45° SLR).
3. Click **`Freeze (MAE)`** in the top bar — the screen pauses and displays exact `Filtered 3D Angle` vs `Raw 3D Angle` to `0.1°`.
4. Measure the same static posture with a smartphone goniometer app across 10–15 samples and compute:
   $$\text{MAE} = \frac{1}{N}\sum_{i=1}^{N} |\theta_{\text{KinePilot}, i} - \theta_{\text{goniometer}, i}|$$

---

## 4. Quick Integration Checklist Before Dec 16

- [ ] **B:** Update `server.py` / LangGraph `EXERCISES` whitelist to `slr`, `mini_squat`, `seated_flexion` + add `extension_lag_events: int = 0` to `Report`.
- [ ] **B:** Implement `POST /api/onboarding` and `POST /api/nudge/demo` (Telegram Bot or SMTP).
- [ ] **C:** Deliver 2–3 synthetic discharge PDFs (zero real PII/PNC) + 3 preset test `.mp4` videos + clinical guideline citations.
- [ ] **A + B + C:** Full end-to-end rehearsal (Onboarding PDF → Live/Preset Rehab → Intentional Fault + Pain ≥ 6 Guardrail Pause → Dashboard ROM Chart + Streak + Live Nudge).
