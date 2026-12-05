# Spatial Spotter · 3-Phone Spatial AI Gym Spotter

Transform any standard gym rack or bench into a zero-wearable **3-camera spatial sensing spotter**. Three synchronized smartphones (`front`, `side`, `top`/`high-45°`) capture each set in 3D, deterministic Computer Vision aligns camera clocks and measures joint biomechanics (with **Shoulder Press / Seated OHP** prioritized #1), Gemini adds grounded multimodal coaching on top, and one glanceable cue lands on a **Pixel Watch** before your next set.

---

## Architecture

```text
[3x Smartphones (/cam?room=&angle=)] ── WS Sync + HTTPS Upload ──┐
  • Front (chest height · master clock)                          │
  • Side (shoulder height · sagittal trunk lean & bar path)      ▼
  • Top / High-45° (scapular plane & rotational symmetry)  [Cloud Run: smart-rack]
                                                           (asia-southeast1 · 4 vCPU · 8 GiB)
[Laptop Dashboard (React + Vite + Tailwind)] ◄─── WS ────► ├─ FastAPI + In-Memory Rooms
  • Persistent Top Bar + 6-Page Flow:                      ├─ Deterministic CV Engine
    /login → /workout → /pair → /record ⇄                  │   (ffmpeg 15fps + MediaPipe Heavy + Sync)
    /result → /summary                                     ├─ Grounded Gemini Engine (4-tier fallback)
                                                           └─ ntfy.sh ──► Pixel Watch Cue
```

---

## Folder Structure

```text
Spatial-Spotter/
├── backend/
│   ├── main.py                 # FastAPI REST + WebSocket hub (/ws/{room}/{role}) + SPA server
│   ├── rooms.py                # In-memory room state, 15s/40s WS heartbeat, sync state
│   ├── schemas.py              # FormAnalysis Pydantic models & CV post-processing guardrails
│   ├── form_rules.py           # Pluggable biomechanics rules (Shoulder Press #1, Bench, Squat)
│   ├── cv_engine.py            # Orchestrator exporting detect -> analyse -> render
│   ├── cv_detect.py            # ffmpeg 15fps CFR normalization + parallel spawn PoseLandmarker
│   ├── cv_analyse.py           # Cross-corr sync, bottom->lockout Rep 1 OHP, fatigue+wobble safety
│   ├── cv_render.py            # Synced H.264 annotated MP4s + 1280x720 @ 3fps 2x2 Gemini grid
│   ├── gemini_engine.py        # google-genai >= 3.7 Interactions API + 4-tier resilience chain
│   ├── notify.py               # Pixel Watch push notifications via ntfy.sh
│   ├── requirements.txt        # Python 3.13 dependencies (opencv-contrib-python, mediapipe, etc.)
│   ├── assets/
│   │   ├── models/             # pose_landmarker_heavy.task
│   │   ├── golden_clips/       # set_1/ and set_2/ (front.mp4, side.mp4, top.mp4)
│   │   └── golden_cache/       # Tier-3 verified golden set cached FormAnalysis JSONs
│   ├── scripts/
│   │   ├── setup_assets.py     # Downloads PoseLandmarker model & builds golden demo sets
│   │   └── smoke_gemini.py     # End-to-end CV + Gemini 4-tier smoke test
│   └── tests/
│       └── test_cv_engine.py   # Unit & integration tests for CV segmentation, sync, and safety
├── frontend/
│   ├── src/
│   │   ├── components/         # TopBar, ToastLayer, Pose3DViewer
│   │   ├── context/            # SessionContext (WS state, countdowns, rest timer, IoT/WearOS)
│   │   └── pages/              # LoginPage, WorkoutPage, PairPage, RecordPage, ResultPage, SummaryPage, CamPage
│   ├── package.json
│   └── vite.config.ts
├── firmware/
│   └── pod/pod.ino             # Optional Tier 3 TinyScreen+ AMG8833 thermal wake-up pod sketch
├── Dockerfile                  # Multi-stage Node 22 + Python 3.13-slim Cloud Run image
├── deploy.ps1                  # One-command Cloud Run deploy (asia-southeast1, Secret Manager)
├── .env.example
├── .gitignore
├── .gcloudignore
└── LICENSE                     # Apache-2.0
```

---

## Local Quickstart (Windows PowerShell)

1. **Configure `.env`** (optional for CV/Golden demo; required for live Gemini & Pixel Watch push):
   ```powershell
   Copy-Item .env.example .env
   # Fill GEMINI_API_KEY and optional NTFY_TOPIC in .env
   ```

2. **Prepare MediaPipe Heavy model & Golden Sets 1–2**:
   ```powershell
   .\.venv\Scripts\python.exe backend\scripts\setup_assets.py
   ```

3. **Run Backend (Port 8080)**:
   ```powershell
   Set-Location backend
   ..\.venv\Scripts\uvicorn.exe main:app --host 0.0.0.0 --port 8080 --reload
   ```

4. **Run Frontend Dev Server (Port 5173)** *(or build `frontend/dist` to serve everything on `:8080`)*:
   ```powershell
   Set-Location frontend
   npm run dev
   ```

---

## Deploy to Google Cloud Run (`asia-southeast1`)

Ensure Secret Manager has a secret named `gemini-key` containing your Gemini API key, then run:

```powershell
.\deploy.ps1 -ProjectId "<YOUR_GCP_PROJECT_ID>" -NtfyTopic "<OPTIONAL_NTFY_TOPIC>"
```

---

## License

Licensed under the **Apache License 2.0** — see [LICENSE](./LICENSE).
