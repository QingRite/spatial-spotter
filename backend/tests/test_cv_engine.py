from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from cv_analyse import (
    analyse_multiview,
    auto_detect_lift,
    segment_reps_bottom_to_lockout,
    sync_camera_clocks,
)
from cv_engine import run_cv_pipeline
from form_rules import FORM_RULES, infer_lift_from_name
from schemas import (
    FaultFinding,
    FormAnalysis,
    SafetyReport,
    WatchCue,
    apply_cv_guardrails,
    clamp_watch_cue,
)
from scripts.setup_assets import synthesize_ohp_multiview_landmarks


def test_shoulder_start_ohp_rep1_counted():
    """
    Critically verifies bottom -> lockout segmentation counts Rep 1 when the lifter
    starts directly from the shoulder rack at t=0 without a preceding eccentric lowering phase.
    """
    fps = 15.0
    # 4 reps starting at bottom (progress = 0.05) -> lockout (1.0) -> bottom (0.05)
    t = np.arange(0, int(10.5 * fps)) / fps
    progress = np.full_like(t, 0.05)

    rep_windows = [(0.4, 1.3, 2.2), (2.7, 3.6, 4.5), (5.0, 6.0, 7.0), (7.5, 8.6, 9.7)]
    for t_s, t_p, t_e in rep_windows:
        for i, ti in enumerate(t):
            if t_s <= ti <= t_p:
                u = (ti - t_s) / (t_p - t_s)
                progress[i] = 0.05 + 0.95 * (0.5 * (1.0 - math.cos(math.pi * u)))
            elif t_p < ti <= t_e:
                u = (ti - t_p) / (t_e - t_p)
                progress[i] = 0.05 + 0.95 * (0.5 * (1.0 + math.cos(math.pi * u)))

    reps = segment_reps_bottom_to_lockout(progress, fps=fps)
    assert len(reps) == 4, f"Expected 4 reps (including Rep 1 from shoulder start), got {len(reps)}"
    assert reps[0]["rep_number"] == 1
    assert abs(reps[0]["peak_sec"] - 1.3) <= 0.15

    # Stationary fidgeting (< min_excursion) should return 0 reps
    fidget = 0.05 + 0.04 * np.sin(2.0 * np.pi * t)
    assert segment_reps_bottom_to_lockout(fidget, fps=fps) == []


def test_top_start_squat_segmentation_and_lift_inference():
    """Verifies top-unracked lifts (starting at lockout ~1.0 -> bottom ~0.0 -> lockout ~1.0) don't false-count t=0."""
    fps = 15.0
    t = np.arange(0, int(8.5 * fps)) / fps
    progress = np.ones_like(t)

    # 3 squats: descend to bottom, drive up to lockout
    squat_windows = [(0.6, 1.6, 2.6), (3.2, 4.2, 5.2), (5.8, 6.8, 7.8)]
    for t_down, t_bot, t_up in squat_windows:
        for i, ti in enumerate(t):
            if t_down <= ti <= t_bot:
                u = (ti - t_down) / (t_bot - t_down)
                progress[i] = 1.0 - 0.90 * (0.5 * (1.0 - math.cos(math.pi * u)))
            elif t_bot < ti <= t_up:
                u = (ti - t_bot) / (t_up - t_bot)
                progress[i] = 0.10 + 0.90 * (0.5 * (1.0 - math.cos(math.pi * u)))

    reps = segment_reps_bottom_to_lockout(progress, fps=fps)
    assert len(reps) == 3
    assert abs(reps[0]["peak_sec"] - 2.6) <= 0.2

    assert infer_lift_from_name("Seated Dumbbell Shoulder Press") == "ohp"
    assert infer_lift_from_name("Barbell Bench Press") == "bench"
    assert infer_lift_from_name("Back Squat") == "squat"


def test_vertical_velocity_cross_correlation_sync_and_fallback():
    """Verifies +/-2s vertical-velocity cross-correlation clock alignment and <0.30 fallback."""
    fps = 15.0
    n = 150
    t = np.arange(n) / fps
    vel_master = np.sin(2.0 * np.pi * 0.5 * t) * np.exp(-0.05 * t)

    # Secondary delayed by +6 frames (+0.40s): t_master = t_sec + 0.40 => v_sec[i] = v_master[i + 6]
    lag_frames = 6
    vel_side = np.interp(t + (lag_frames / fps), t, vel_master)
    # Uncorrelated noise for top camera (<0.30 correlation -> zero-offset fallback)
    rng = np.random.default_rng(42)
    vel_noise = rng.normal(0.0, 0.000001, size=n)

    kin_map = {
        "front": {"fps": fps, "vertical_vel": vel_master},
        "side": {"fps": fps, "vertical_vel": vel_side},
        "top": {"fps": fps, "vertical_vel": vel_noise},
    }
    sync = sync_camera_clocks(kin_map, max_lag_sec=2.0, min_corr=0.30)
    assert sync["front"]["offset_sec"] == 0.0
    assert abs(sync["side"]["offset_sec"] - 0.40) <= (1.0 / fps + 0.01)
    assert sync["side"]["fallback"] is False
    assert sync["top"]["offset_sec"] == 0.0
    assert sync["top"]["fallback"] is True


def test_fatigue_danger_rule_and_wobble_cap_300():
    """
    Verifies danger_flag triggers ONLY when velocity_loss > 20% AND wobble_spike > 50%,
    and wobble_spike_pct is capped at 300.0%.
    """
    specs = [
        {"conc_sec": 0.75, "ecc_sec": 0.85, "trunk_lean_deg": 6.0, "forearm_deg": 4.0, "lockout_deg": 170.0, "asym_pct": 2.0, "flare_deg": 45.0, "wobble_amp": 0.001},
        {"conc_sec": 0.78, "ecc_sec": 0.85, "trunk_lean_deg": 7.0, "forearm_deg": 5.0, "lockout_deg": 169.0, "asym_pct": 3.0, "flare_deg": 46.0, "wobble_amp": 0.001},
        # Rep 3: slow (>20% velocity loss) AND extreme wobble -> capped at 300%, danger_flag = True
        {"conc_sec": 1.45, "ecc_sec": 0.95, "trunk_lean_deg": 23.0, "forearm_deg": 16.0, "lockout_deg": 150.0, "asym_pct": 14.0, "flare_deg": 85.0, "wobble_amp": 0.120},
    ]
    views, dur = synthesize_ohp_multiview_landmarks(
        specs, fps=15, side_offset_sec=0.33, top_offset_sec=-0.20
    )
    detections = {
        ang: {"angle": ang, "fps": 15.0, "frame_count": len(frames), "duration_sec": dur, "frames": frames}
        for ang, frames in views.items()
    }
    res = analyse_multiview(detections, lift_override="auto", set_number=1, target_reps=3)
    tel = res["telemetry"]

    assert tel["detected_lift"] == "ohp"
    assert tel["rep_count"] == 3
    assert tel["safety"]["failure_risk"] is True
    rep3 = tel["safety"]["reps"][2]
    assert rep3["velocity_loss_pct"] > 20.0
    assert rep3["wobble_spike_pct"] == 300.0  # Capped at 300%!
    assert rep3["danger_flag"] is True

    # Verify Shoulder Press trunk lean fault was flagged on side camera
    red_keys = {f["metric_key"] for f in tel["findings"] if f["severity"] == "red"}
    assert "trunk_lean_deg" in red_keys
    assert "scapular_plane_flare_deg" in red_keys


def test_watch_cue_and_cv_guardrails():
    cue = clamp_watch_cue(
        WatchCue(
            headline="Keep your lower ribs stacked down right now",
            cue_text="Make sure you brace your core tightly and keep your ribs pinned down on every single overhead rep today",
            priority="warning",
        )
    )
    assert len(cue.headline.split()) <= 4
    assert len(cue.cue_text.split()) <= 12

    dummy_analysis = FormAnalysis(
        set_number=1,
        detected_lift="ohp",
        detected_equipment="Dumbbells",
        rep_count=99,  # Hallucinated count -> must be overwritten by CV truth (5)
        overall_score=80,
        summary_text="Good set.",
        findings=[
            FaultFinding(
                id="f1",
                title="Backward Trunk Lean",
                severity="red",
                timestamp_sec=999.0,  # Out of bounds -> clamped to duration_sec
                planes_involved=["side"],
                explanation="Arched back.",
                fix_cue="Ribs down.",
            )
        ],
        safety=SafetyReport(failure_risk=False, summary="LLM said safe."),
        next_set_watch_cue=cue,
    )
    cv_tel = {
        "rep_count": 5,
        "safety": {
            "failure_risk": True,
            "fatigue_detected": True,
            "max_velocity_loss_pct": 31.2,
            "max_wobble_spike_pct": 88.4,
            "summary": "CV danger.",
            "reps": [],
        },
    }
    guarded = apply_cv_guardrails(dummy_analysis, cv_tel, duration_sec=12.5)
    assert guarded.rep_count == 5
    assert guarded.safety.failure_risk is True
    assert guarded.findings[0].timestamp_sec == 12.5


def test_golden_set_1_end_to_end_pipeline(tmp_path: Path):
    clips_dir = BACKEND_DIR / "assets" / "golden_clips" / "set_1"
    if not (clips_dir / "front.mp4").exists():
        pytest.skip("golden_set_1 clips not generated yet")

    raw_clips = {ang: clips_dir / f"{ang}.mp4" for ang in ("front", "side", "top")}
    out_dir = tmp_path / "session_set_1"
    cv_out = run_cv_pipeline(
        raw_clips=raw_clips,
        session_set_dir=out_dir,
        lift_override="auto",
        set_number=1,
        target_reps=6,
        parallel_detect=True,
    )
    tel = cv_out["telemetry"]
    assert tel["detected_lift"] == "ohp"
    assert tel["rep_count"] == 5
    assert tel["safety"]["failure_risk"] is True
    assert Path(cv_out["grid_video"]).exists()
    for ang in ("front", "side", "top"):
        assert Path(cv_out["annotated_videos"][ang]).exists()
