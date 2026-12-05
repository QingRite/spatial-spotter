from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable, Optional

from cv_analyse import (
    analyse_multiview,
    auto_detect_lift,
    extract_view_kinematics,
    segment_reps_bottom_to_lockout,
    sync_camera_clocks,
)
from cv_detect import (
    detect_multiview,
    normalize_video_cfr,
    resolve_ffmpeg_exe,
    resolve_pose_model_path,
)
from cv_render import render_multiview_outputs

__all__ = [
    "run_cv_pipeline",
    "detect_multiview",
    "analyse_multiview",
    "render_multiview_outputs",
    "normalize_video_cfr",
    "extract_view_kinematics",
    "auto_detect_lift",
    "sync_camera_clocks",
    "segment_reps_bottom_to_lockout",
    "resolve_ffmpeg_exe",
    "resolve_pose_model_path",
]


def run_cv_pipeline(
    raw_clips: dict[str, Path],
    session_set_dir: Path,
    lift_override: str = "auto",
    set_number: int = 1,
    target_reps: Optional[int] = None,
    prior_set_summary: Optional[dict[str, Any]] = None,
    parallel_detect: bool = True,
    progress_cb: Optional[Callable[[str], None]] = None,
) -> dict[str, Any]:
    """
    Full deterministic 3-stage CV pipeline (detect -> analyse -> render):
    1. Normalize clips (15 fps CFR, 480p, libx264, yuv420p) & run parallel MediaPipe PoseLandmarker.
    2. Cross-correlate vertical velocity onto front master clock, segment reps bottom -> lockout,
       evaluate pluggable form_rules.py thresholds, and compute velocity-loss + wobble safety.
    3. Render browser-safe synced annotated MP4s + 1280x720 @ 3 fps timestamped 2x2 grid MP4,
       and persist telemetry.json + cv_full.json.
    """
    session_set_dir.mkdir(parents=True, exist_ok=True)
    work_dir = session_set_dir / "work"

    # Stage 1: Detect
    detections = detect_multiview(
        raw_clips=raw_clips,
        work_dir=work_dir,
        target_fps=15,
        parallel=parallel_detect,
        progress_cb=progress_cb,
    )

    # Stage 2: Analyse
    if progress_cb:
        progress_cb(
            "Synchronizing camera clocks via vertical-velocity cross-correlation & scoring form rules..."
        )
    analysis_bundle = analyse_multiview(
        detections=detections,
        lift_override=lift_override,
        set_number=set_number,
        target_reps=target_reps,
        prior_set_summary=prior_set_summary,
    )

    # Stage 3: Render
    render_outputs = render_multiview_outputs(
        detections=detections,
        analysis_bundle=analysis_bundle,
        output_dir=session_set_dir,
        progress_cb=progress_cb,
    )

    telemetry = analysis_bundle["telemetry"]
    cv_full = analysis_bundle["cv_full"]

    telemetry_path = session_set_dir / "telemetry.json"
    cv_full_path = session_set_dir / "cv_full.json"

    telemetry_path.write_text(json.dumps(telemetry, indent=2), encoding="utf-8")
    cv_full_path.write_text(json.dumps(cv_full), encoding="utf-8")

    return {
        "telemetry": telemetry,
        "cv_full": cv_full,
        "telemetry_path": str(telemetry_path),
        "cv_full_path": str(cv_full_path),
        "annotated_videos": render_outputs["annotated_videos"],
        "grid_video": render_outputs["grid_video"],
    }
