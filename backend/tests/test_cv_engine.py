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
        {"conc_sec": 1.45, "ecc_sec": 0.95, "trunk_lean_deg": 26.0, "forearm_deg": 16.0, "lockout_deg": 150.0, "asym_pct": 14.0, "flare_deg": 85.0, "wobble_amp": 0.120},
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


def test_15_shoulder_press_fault_matrix_and_rubric():
    from gemini_engine import build_system_instruction

    ohp = FORM_RULES["ohp"]
    fault_nums = {r.fault_number for r in ohp.rules}
    assert fault_nums == set(range(1, 16)), f"Expected all 15 canonical OHP faults, got {fault_nums}"

    rule_map = {r.key: r for r in ohp.rules}
    assert rule_map["trunk_lean_deg"].green_limit == 14.0
    assert rule_map["trunk_lean_deg"].amber_limit == 22.0
    assert rule_map["weight_tilt_deg"].green_limit == 6.0
    assert rule_map["weight_tilt_deg"].amber_limit == 12.0
    assert rule_map["forearm_outward_deg"].green_limit == 16.0
    assert rule_map["forearm_outward_deg"].amber_limit == 26.0
    assert rule_map["wrists_bent_back"].detection_owner == "gemini_visual_primary"
    assert rule_map["wrists_bent_back"].direction == "visual_only"

    sys_prompt = build_system_instruction(ohp)
    assert "#15 Wrists Bent Back" in sys_prompt
    assert "dorsal wrist crease" in sys_prompt


def test_side_view_occluded_far_limb_never_snaps_to_zero():
    """Verifies an occluded far-side limb (vis < 0.25) falls back to its near-side twin instead of (0, 0)."""
    specs = [
        {"conc_sec": 0.85, "ecc_sec": 0.90, "trunk_lean_deg": 7.0, "forearm_deg": 5.0, "lockout_deg": 170.0, "asym_pct": 2.0, "flare_deg": 45.0, "wobble_amp": 0.002},
        {"conc_sec": 0.85, "ecc_sec": 0.90, "trunk_lean_deg": 8.0, "forearm_deg": 5.0, "lockout_deg": 169.0, "asym_pct": 2.0, "flare_deg": 45.0, "wobble_amp": 0.002},
    ]
    views, dur = synthesize_ohp_multiview_landmarks(specs, fps=15, side_offset_sec=0.0, top_offset_sec=0.0)
    # Hide entire far-side right limb on side view (vis=0.05, raw coords at 0.0)
    for frame in views["side"]:
        for far_idx in (12, 14, 16, 24, 26, 28):
            frame["landmarks"][far_idx]["x"] = 0.0
            frame["landmarks"][far_idx]["y"] = 0.0
            frame["landmarks"][far_idx]["v"] = 0.05

    detections = {
        ang: {"angle": ang, "fps": 15.0, "frame_count": len(frames), "duration_sec": dur, "frames": frames}
        for ang, frames in views.items()
    }
    res = analyse_multiview(detections, lift_override="ohp", set_number=1, target_reps=2)
    side_coords = res["kinematics_by_angle"]["side"]["coords"]
    # Occluded right wrist (16) must stay on the body (~0.4-0.6), NEVER snapped to 0.0!
    assert float(np.min(side_coords[16, :, 0])) > 0.25
    assert float(np.min(side_coords[16, :, 1])) > 0.05
    # Tracking quality must report occluded right arm for Gemini to vet
    occluded = res["telemetry"]["tracking_quality"]["side"]["occluded_joints"]
    assert "right_elbow" in occluded and "right_wrist" in occluded


def test_gemini_primary_vetting_rubric_and_zero_rep_rescue():
    from gemini_engine import build_system_instruction

    sys_prompt = build_system_instruction(FORM_RULES["ohp"])
    assert "GEMINI IS PRIMARY, CV IS COMPLEMENTARY" in sys_prompt
    assert "FACT-CHECK & VET THE PLOTTED CV SKELETON LINES" in sys_prompt

    # When CV detects 0 reps due to heavy occlusion, Gemini's visually verified rep count rescues it
    draft_analysis = FormAnalysis(
        set_number=1,
        detected_lift="ohp",
        detected_equipment="Seated Dumbbell Shoulder Press",
        rep_count=6,
        overall_score=84,
        summary_text="Visually counted 6 clean reps.",
        cv_tracking_confidence="low",
        cv_vetting_notes="Side skeleton occluded; visually verified all 6 reps directly from video.",
        findings=[],
        safety=SafetyReport(),
        next_set_watch_cue=WatchCue(headline="Ribs down", cue_text="Keep ribs down on lockout."),
    )
    guarded = apply_cv_guardrails(draft_analysis, {"rep_count": 0}, duration_sec=14.0)
    assert guarded.rep_count == 6


def test_anti_false_alarm_filters_jitter_occlusion_and_cap():
    """
    Regression test for all 4 CV anti-false-alarm fixes:
    1) Setup tilt at 0.1s before rep liftoff is NOT flagged.
    2) Single-frame MediaPipe jitter spike during a rep is filtered out.
    3) Side camera with occluded arm (vis < 0.60) and bogus 75° lockout is excluded.
    4) Surfaced faults per set are capped to Top 3.
    """
    specs = [
        {"conc_sec": 0.90, "ecc_sec": 0.90, "trunk_lean_deg": 6.0, "forearm_deg": 4.0, "lockout_deg": 170.0, "asym_pct": 2.0, "flare_deg": 45.0, "wobble_amp": 0.002},
        {"conc_sec": 0.90, "ecc_sec": 0.90, "trunk_lean_deg": 6.5, "forearm_deg": 4.5, "lockout_deg": 169.0, "asym_pct": 2.0, "flare_deg": 46.0, "wobble_amp": 0.002},
    ]
    views, dur = synthesize_ohp_multiview_landmarks(specs, fps=15, side_offset_sec=0.0, top_offset_sec=0.0)

    # Inject huge setup flare at t=0.0..0.2s (frames 0..2) on front camera -> must NOT fire!
    for f_i in range(3):
        views["front"][f_i]["landmarks"][15]["x"] = 0.15
        views["front"][f_i]["landmarks"][16]["x"] = 0.85

    # Inject a 1-frame MediaPipe wrist glitch mid-Rep 1 (frame 15) -> must be rejected by median+sustained gate!
    views["front"][15]["landmarks"][15]["x"] = 0.12
    views["front"][15]["landmarks"][15]["y"] = 0.10

    # Corrupt SIDE camera elbows/wrists with low visibility (vis=0.35 < 0.60) & bogus bent angle -> must be excluded!
    for frame in views["side"]:
        for idx in (13, 14, 15, 16):
            frame["landmarks"][idx]["v"] = 0.35
            frame["landmarks"][idx]["x"] = 0.72
            frame["landmarks"][idx]["y"] = 0.55

    detections = {
        ang: {"angle": ang, "fps": 15.0, "frame_count": len(frames), "duration_sec": dur, "frames": frames}
        for ang, frames in views.items()
    }
    res = analyse_multiview(detections, lift_override="ohp", set_number=1, target_reps=2)
    tel = res["telemetry"]
    flagged = [f for f in tel["findings"] if f["severity"] in ("red", "amber")]
    assert len(flagged) == 0, f"Clean set with setup/jitter/occluded side should have 0 false alarms, got: {flagged}"

    # Verify top-3 fault cap on a multi-fault set (5+ simultaneous faults -> at most 3 surfaced)
    bad_specs = [
        {"conc_sec": 0.80, "ecc_sec": 0.90, "trunk_lean_deg": 28.0, "forearm_deg": 32.0, "lockout_deg": 135.0, "asym_pct": 18.0, "flare_deg": 88.0, "wobble_amp": 0.002},
        {"conc_sec": 1.35, "ecc_sec": 0.90, "trunk_lean_deg": 30.0, "forearm_deg": 34.0, "lockout_deg": 132.0, "asym_pct": 20.0, "flare_deg": 89.0, "wobble_amp": 0.040},
    ]
    bad_views, bad_dur = synthesize_ohp_multiview_landmarks(bad_specs, fps=15, side_offset_sec=0.0, top_offset_sec=0.0)
    bad_dets = {
        ang: {"angle": ang, "fps": 15.0, "frame_count": len(frames), "duration_sec": bad_dur, "frames": frames}
        for ang, frames in bad_views.items()
    }
    bad_tel = analyse_multiview(bad_dets, lift_override="ohp", set_number=1)["telemetry"]
    bad_flagged = [f for f in bad_tel["findings"] if f["severity"] in ("red", "amber")]
    assert 1 <= len(bad_flagged) <= 3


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
