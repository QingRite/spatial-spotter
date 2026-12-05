from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from dotenv import load_dotenv
load_dotenv(BACKEND_DIR.parent / ".env")

from cv_engine import run_cv_pipeline
from gemini_engine import run_grounded_gemini_analysis


async def main() -> None:
    clips_dir = BACKEND_DIR / "assets" / "golden_clips" / "set_1"
    raw_clips = {ang: clips_dir / f"{ang}.mp4" for ang in ("front", "side", "top")}
    out_dir = BACKEND_DIR / "static" / "sessions" / "_smoke_test" / "set_1"

    print("[smoke_gemini] Running CV pipeline on golden_set_1...")
    cv_res = run_cv_pipeline(
        raw_clips=raw_clips,
        session_set_dir=out_dir,
        lift_override="ohp",
        set_number=1,
        target_reps=6,
        parallel_detect=False,
    )

    print("[smoke_gemini] Running 4-tier grounded Gemini analysis...")
    analysis, ix_id = await run_grounded_gemini_analysis(
        grid_video_path=Path(cv_res["grid_video"]),
        telemetry=cv_res["telemetry"],
        set_number=1,
        plan_target={"exercise": "Seated Dumbbell Shoulder Press", "reps": "6", "weight": "2x8 kg"},
        golden_set_id=1,
        progress_cb=lambda msg: print(f"  -> {msg}"),
    )

    print(f"[smoke_gemini] Success! source={analysis.analysis_source} | model={analysis.model_used} | ix_id={ix_id}")
    print(f"[smoke_gemini] Reps={analysis.rep_count} | Score={analysis.overall_score}/100 | FailureRisk={analysis.safety.failure_risk}")
    print(f"[smoke_gemini] Watch Cue: '{analysis.next_set_watch_cue.headline}' — {analysis.next_set_watch_cue.cue_text}")
    print(json.dumps(analysis.model_dump(), indent=2)[:800] + "\n...")


if __name__ == "__main__":
    asyncio.run(main())
