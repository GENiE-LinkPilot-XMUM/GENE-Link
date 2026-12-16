# KinePilot cloud deployment guide (GitHub + Vercel + Render / Railway)

> **Disclaimer:** this is a hackathon demonstration prototype. It uses simulated records and volunteer test data only. It is not a medical device or clinical advice.

---

## 1. Deployment architecture

```text
[Patient browser (HTTPS)]
        │  UI and the offline MediaPipe 3D model (/vendor/*.wasm, *.task; camera inference runs locally)
        ▼
[Vercel (Next.js App Router, Root Directory = frontend)]
        │  Next.js rewrites: /api/*  ──▶  ${NEXT_PUBLIC_API_ORIGIN}/api/*
        ▼
[Render or Railway (FastAPI backend: server.py + SQLite + seed_demo.py)]
        │  Optional calls: Gemini API (gemini-3.5-flash) / Telegram Bot / SMTP
```

**Why this setup works:**
- **HTTPS end to end:** the browser can call `getUserMedia` for the camera without any extra certificate setup.
- **Same-origin proxy, no CORS:** `frontend/next.config.ts` forwards every `/api/*` request from the Vercel server to the backend domain, so the browser never hits a CORS error. A trailing `/` in the environment variable is removed automatically.
- **Built-in resilience and fallback:** `frontend/src/lib/api.ts` uses 6–12 s timeouts for cross-region networks and free-tier backend cold starts. If a sleeping backend times out, the UI falls back to **Demo Mock** mode instead of breaking.

---

## 2. Deployment files already in the repository

| File | Platform | Purpose |
|---|---|---|
| `render.yaml` | Render | One-click Blueprint: Python 3.12.8, runs `seed_demo.py`, listens on `$PORT`, health check `/api/health` |
| `railway.json` | Railway | Nixpacks build and start command, `/api/health` health check (60 s timeout), restart on failure |
| `Procfile` | Railway / generic PaaS | Standard web start command as a fallback |
| `frontend/vercel.json` | Vercel | One-year caching for the offline `/vendor/*` MediaPipe model and `Permissions-Policy: camera=(self)` for same-origin camera access |
| `frontend/next.config.ts` | Vercel | Reads `API_ORIGIN` or `NEXT_PUBLIC_API_ORIGIN`, removes a trailing `/`, and proxies `/api/:path*` |

---

## 3. Before deploying (GitHub)

Make sure the branch you want to deploy (`main` or `dev-cxy`, for example) contains the files above and has been pushed to the GitHub repository (for example, `GENiE-LinkPilot-XMUM/GENE-Link`).

> **Security note:** `next` in `frontend/package.json` is already at `^15.5.31` (the fix for CVE-2025-66478), so the build passes Vercel's security scan.

---

## 4. Step 1: deploy the backend (choose Render or Railway)

**Deploy the backend first and obtain its public HTTPS domain before configuring and deploying the frontend.**

### Option A: Render (free tier, no card required; includes `render.yaml`)

#### Method 1: one-click Blueprint import (recommended)
1. Sign in at [render.com](https://render.com) → **New +** → **Blueprint**.
2. Select your GitHub repository and target branch (`main` or `dev-cxy`). Render detects `render.yaml` in the repository root.
3. If you want real LLM reasoning and real notifications, fill in the optional environment variables (leave them empty to use the rule engine and preview mode automatically):
   - `GEMINI_API_KEY`: Gemini API key (enables the real planning agent, care agent and red-team test)
   - `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`: Telegram bot credentials (enables real reminder messages)
   - `KINEPILOT_DB`: optional database path (defaults to `kinepilot.db` in the current directory)
4. Click **Apply** to deploy.

#### Method 2: create a Web Service manually
1. **New +** → **Web Service** → connect the GitHub repository.
2. Fill in these settings:
   - **Root Directory:** leave empty
   - **Runtime:** `Python 3`
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `python seed_demo.py && uvicorn server:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path:** `/api/health`
3. Add the environment variable `PYTHON_VERSION` = `3.12.8`, then add `GEMINI_API_KEY` and any other optional variables.

### Option B: Railway (does not sleep; more reliable for a live demo)
1. Sign in at [railway.com](https://railway.com) → **New Project** → **Deploy from GitHub repo** → select the repository.
2. Railway reads `railway.json` and `Procfile` from the repository root automatically.
3. Add `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` in **Variables** as needed.
4. Go to **Settings → Networking** and click **Generate Domain** to obtain a public HTTPS domain.

### Verify the backend
After deployment, open this URL in a browser:
```text
https://<your-backend-domain>/api/health
```
A JSON response like the one below means the backend is running:
```json
{
  "ok": true,
  "agent": "llm",
  "model": "gemini-3.5-flash",
  "telegram": false
}
```
*(Without `GEMINI_API_KEY`, `"agent"` shows `"rules"`; that is the normal fallback.)*

---

## 5. Step 2: deploy the frontend (Vercel)

1. Sign in at [vercel.com](https://vercel.com) → **Add New…** → **Project** → import the same GitHub repository.
2. **Critical settings (check each one):**
   - **Framework Preset:** `Next.js`
   - **Root Directory:** click **Edit** and choose **`frontend`** (required; otherwise Vercel cannot find `package.json`)
   - **Production Branch:** the branch you pushed (`main` or `dev-cxy`)
3. Add one **Environment Variable**:
   - **Name:** `NEXT_PUBLIC_API_ORIGIN` (or `API_ORIGIN`)
   - **Value:** `https://<your-backend-domain>` (for example, `https://kinepilot-api.onrender.com`; a trailing `/` is optional and handled automatically)
4. Click **Deploy**. After 1–2 minutes the frontend HTTPS URL is ready (for example, `https://kinepilot.vercel.app`).

> **Important:** the `rewrites` in `frontend/next.config.ts` are baked in **during the Vercel build**. If you change the backend domain or `NEXT_PUBLIC_API_ORIGIN` later, go to **Deployments → … → Redeploy** so the build picks up the new value.

---

## 6. Step 3: end-to-end acceptance checklist after deployment

1. **Status light (top right):** open `https://<your-frontend-domain>/dashboard`. It should show **`API Live`** (green dot), and the ROM chart should show the 10-day demo story for `Alex`, `Mei` and `Sam`.
2. **Onboarding PDF parsing:** open `/onboarding` and upload `samples/Simulated_ACL_Week4_Discharge.pdf`. The page should say `parsed server-side`.
3. **HTTPS camera and offline model:** open `/train` and click **`Enable camera`**. The camera permission prompt should appear and the green/red skeleton with `3D world_landmarks` angles should move smoothly. Use **`Simulated Pose`** on a machine without a camera to exercise the full flow.
4. **Safety guardrail:** finish a session with the pain slider at `VAS >= 6` and submit. The red **`SAFETY PAUSE`** and `0 reps` block should trigger.
5. **Clinician triage and red-team test:** open `/clinician`, confirm that the at-risk patients (Mei / Sam) are listed, then click **Run now** (care agent) and **Run test** (red-team test); both should return real logs.

---

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Top right shows `Auto` (offline fallback) on first open of a Render free instance | Render free instances sleep after 15 minutes without requests and need 30–50 s to wake | Open `https://<backend-domain>/api/health` once to wake it, then refresh the frontend |
| Test data entered yesterday resets to the default demo data today | Free Render/Railway disks are ephemeral; each restart runs `python seed_demo.py` | Expected demo behaviour. For persistence, attach a Volume and point `KINEPILOT_DB` at a persistent directory |
| Vercel build log says it cannot find `package.json` | Frontend root directory was not set | Set **Settings → General → Root Directory** to `frontend` and Redeploy |
| `/api/*` returns 404 or the UI stays in Mock mode | `NEXT_PUBLIC_API_ORIGIN` is missing, wrong, or was changed without a Redeploy | Check that the backend `/api/health` is reachable, verify the Vercel environment variable, then trigger a **Redeploy** |

---

## 8. GitHub Pages static demo (judge access)

The repository publishes a static browser demo at:

**https://genie-linkpilot-xmum.github.io/GENE-Link/** (redirects to `/GENE-Link/dashboard/`)

It is built from the frontend and hosted on the `gh-pages` branch. It runs the patient-side UI and the
deterministic browser fallback without a backend, so it needs no install or API key. The clinician
triage, care agent, red-team test, Telegram nudges and Gemini calls need the full local app (or the
cloud deployment above). All data in the demo is simulated.
