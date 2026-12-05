# Backend Assets

Place the following local assets here before running CV on real video clips or deploying to Cloud Run:

1. `pose_landmarker_heavy.task`
   - Download from Google MediaPipe Models:
     https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task
   - Or run `backend/scripts/download_model.py` to fetch it automatically.

2. `golden_sets/`
   - `golden_sets/golden_set_1/{front,side,top}.mp4` (+ optional `golden_set_1_cache.json`)
   - `golden_sets/golden_set_2/{front,side,top}.mp4` (+ optional `golden_set_2_cache.json`)
