from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np
from scipy.signal import savgol_filter

from form_rules import ExerciseProfile, FORM_RULES, MetricRule, get_profile
from schemas import (
    FaultFinding,
    MissedFaultItem,
    ProofComparison,
    RepSafetyItem,
    SafetyReport,
    WatchCue,
    clamp_watch_cue,
)


def _angle_3pt_deg(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> np.ndarray:
    """Vectorized interior angle ABC in degrees for arrays of shape (N, 2) or (N, 3)."""
    ba = a - b
    bc = c - b
    norm_ba = np.linalg.norm(ba, axis=-1)
    norm_bc = np.linalg.norm(bc, axis=-1)
    denom = np.maximum(norm_ba * norm_bc, 1e-6)
    cos_ang = np.clip(np.sum(ba * bc, axis=-1) / denom, -1.0, 1.0)
    return np.degrees(np.arccos(cos_ang))


def _interp_and_smooth(arr: np.ndarray, valid: np.ndarray, smooth_win: int = 5) -> np.ndarray:
    n = len(arr)
    if n == 0:
        return arr
    out = arr.astype(np.float64).copy()
    idx = np.arange(n)
    if np.any(valid):
        out[~valid] = np.interp(idx[~valid], idx[valid], out[valid])
    else:
        out[:] = 0.0
    if n >= smooth_win and smooth_win >= 3:
        win = smooth_win if smooth_win % 2 == 1 else smooth_win + 1
        if n >= win:
            out = savgol_filter(out, window_length=win, polyorder=2, mode="interp")
    return out


def extract_view_kinematics(detection: dict[str, Any]) -> dict[str, Any]:
    """Extract smoothed per-frame biomechanical curves from a single camera's 33 landmarks."""
    fps = float(detection.get("fps", 15.0))
    frames = detection.get("frames", [])
    n = len(frames)
    if n == 0:
        raise ValueError(f"Camera '{detection.get('angle')}' contains 0 frames.")

    coords = np.zeros((33, n, 3), dtype=np.float64)
    wcoords = np.zeros((33, n, 3), dtype=np.float64)
    vis = np.zeros((33, n), dtype=np.float64)
    detected_mask = np.zeros(n, dtype=bool)

    for f_i, frame in enumerate(frames):
        lms = frame.get("landmarks") or []
        if frame.get("detected") and len(lms) >= 29:
            detected_mask[f_i] = True
            for lm_i in range(min(33, len(lms))):
                lm = lms[lm_i]
                coords[lm_i, f_i, 0] = float(lm.get("x", 0.5))
                coords[lm_i, f_i, 1] = float(lm.get("y", 0.5))
                coords[lm_i, f_i, 2] = float(lm.get("z", 0.0))
                vis[lm_i, f_i] = float(lm.get("v", 0.9))
                wcoords[lm_i, f_i, 0] = float(lm.get("wx", 0.0))
                wcoords[lm_i, f_i, 1] = float(lm.get("wy", 0.0))
                wcoords[lm_i, f_i, 2] = float(lm.get("wz", 0.0))

    for lm_i in range(33):
        valid = detected_mask & (vis[lm_i] >= 0.25)
        for c_i in range(3):
            coords[lm_i, :, c_i] = _interp_and_smooth(coords[lm_i, :, c_i], valid, smooth_win=5)
            wcoords[lm_i, :, c_i] = _interp_and_smooth(wcoords[lm_i, :, c_i], valid, smooth_win=5)

    sh_l, sh_r = coords[11, :, :2], coords[12, :, :2]
    el_l, el_r = coords[13, :, :2], coords[14, :, :2]
    wr_l, wr_r = coords[15, :, :2], coords[16, :, :2]
    hip_l, hip_r = coords[23, :, :2], coords[24, :, :2]
    kn_l, kn_r = coords[25, :, :2], coords[26, :, :2]
    an_l, an_r = coords[27, :, :2], coords[28, :, :2]

    sh_mid = 0.5 * (sh_l + sh_r)
    el_mid = 0.5 * (el_l + el_r)
    wr_mid = 0.5 * (wr_l + wr_r)
    hip_mid = 0.5 * (hip_l + hip_r)
    kn_mid = 0.5 * (kn_l + kn_r)
    an_mid = 0.5 * (an_l + an_r)

    torso_vec = sh_mid - hip_mid
    torso_len_series = np.linalg.norm(torso_vec, axis=-1)
    torso_len = float(max(0.08, np.median(torso_len_series)))

    sh_span_series = np.linalg.norm(sh_r - sh_l, axis=-1)
    shoulder_width = float(max(0.06, np.median(sh_span_series)))

    # Positive as wrists rise ABOVE shoulders (image y decreases upward)
    wrist_elev_norm = (sh_mid[:, 1] - wr_mid[:, 1]) / torso_len
    # Standing hip reference = 10th percentile of hip_y (highest physical standing position)
    hip_stand_y = float(np.percentile(hip_mid[:, 1], 10))
    squat_stand_norm = 1.0 - ((hip_mid[:, 1] - hip_stand_y) / torso_len)

    # Combined vertical motion signal for cross-correlation clock alignment
    wrist_range = float(np.percentile(wrist_elev_norm, 92) - np.percentile(wrist_elev_norm, 8))
    hip_range = float(np.percentile(squat_stand_norm, 92) - np.percentile(squat_stand_norm, 8))
    primary_motion = wrist_elev_norm if wrist_range >= hip_range else squat_stand_norm
    dt = 1.0 / max(1.0, fps)
    vertical_vel = np.gradient(primary_motion, dt)

    # Joint metrics
    # 1) Trunk lean in degrees relative to vertical (0, -1)
    trunk_dx = np.abs(sh_mid[:, 0] - hip_mid[:, 0])
    trunk_dy = np.maximum(1e-4, hip_mid[:, 1] - sh_mid[:, 1])
    trunk_lean_deg = np.degrees(np.arctan2(trunk_dx, trunk_dy))

    # 2) Forearm vertical stack (wrist relative to elbow vs straight up)
    fa_l_deg = np.degrees(
        np.arctan2(np.abs(wr_l[:, 0] - el_l[:, 0]), np.maximum(1e-4, el_l[:, 1] - wr_l[:, 1]))
    )
    fa_r_deg = np.degrees(
        np.arctan2(np.abs(wr_r[:, 0] - el_r[:, 0]), np.maximum(1e-4, el_r[:, 1] - wr_r[:, 1]))
    )
    forearm_vertical_deg = 0.5 * (fa_l_deg + fa_r_deg)

    # 3) Elbow extension / lockout angle
    el_ang_l = _angle_3pt_deg(sh_l, el_l, wr_l)
    el_ang_r = _angle_3pt_deg(sh_r, el_r, wr_r)
    angle_name = detection.get("angle", "front")
    if angle_name == "side":
        # Prefer nearer arm with higher visibility on side profile
        mean_vis_l = float(np.mean(vis[13] + vis[15]))
        mean_vis_r = float(np.mean(vis[14] + vis[16]))
        elbow_lockout_deg = el_ang_l if mean_vis_l >= mean_vis_r else el_ang_r
        forearm_vertical_deg = fa_l_deg if mean_vis_l >= mean_vis_r else fa_r_deg
    else:
        elbow_lockout_deg = 0.5 * (el_ang_l + el_ang_r)

    # 4) L/R wrist height asymmetry (% of shoulder width) & bar/weight tilt angle
    lr_top_asymmetry_pct = (np.abs(wr_l[:, 1] - wr_r[:, 1]) / shoulder_width) * 100.0
    wrist_span_x = np.maximum(0.05, np.abs(wr_r[:, 0] - wr_l[:, 0]))
    weight_tilt_deg = np.degrees(np.arctan2(np.abs(wr_l[:, 1] - wr_r[:, 1]), wrist_span_x))

    # 5) Scapular plane flare angle (primarily meaningful on top / high-45 view)
    # Measure horizontal elbow spread vs forward tuck component
    sh_axis = sh_r - sh_l
    sh_axis_len = np.maximum(1e-4, np.linalg.norm(sh_axis, axis=-1, keepdims=True))
    sh_unit = sh_axis / sh_axis_len
    # Perpendicular screen axis (forward in high-45 camera looking down at lifter)
    fwd_unit = np.stack([-sh_unit[:, 1], sh_unit[:, 0]], axis=-1)

    ua_l = el_l - sh_l
    ua_r = el_r - sh_r
    lat_l = np.abs(np.sum(ua_l * sh_unit, axis=-1))
    lat_r = np.abs(np.sum(ua_r * sh_unit, axis=-1))
    fwd_l = np.abs(np.sum(ua_l * fwd_unit, axis=-1))
    fwd_r = np.abs(np.sum(ua_r * fwd_unit, axis=-1))

    # Incorporate 3D world Z forward tuck if world landmarks are populated
    has_world = float(np.max(np.abs(wcoords[13, :, 2] - wcoords[11, :, 2]))) > 0.015
    if has_world:
        w_ua_l = wcoords[13, :, :] - wcoords[11, :, :]
        w_ua_r = wcoords[14, :, :] - wcoords[12, :, :]
        w_lat = 0.5 * (np.abs(w_ua_l[:, 0]) + np.abs(w_ua_r[:, 0]))
        w_fwd = 0.5 * (np.abs(w_ua_l[:, 2]) + np.abs(w_ua_r[:, 2]))
        scapular_plane_flare_deg = np.degrees(np.arctan2(w_lat, np.maximum(1e-4, w_fwd)))
    else:
        lat_mean = 0.5 * (lat_l + lat_r)
        fwd_mean = np.maximum(1e-4, 0.5 * (fwd_l + fwd_r))
        scapular_plane_flare_deg = np.degrees(np.arctan2(lat_mean, fwd_mean))

    # 6) Squat metrics: knee valgus & knee flexion depth
    ankle_span = np.maximum(0.05, np.abs(an_r[:, 0] - an_l[:, 0]))
    knee_span = np.abs(kn_r[:, 0] - kn_l[:, 0])
    knee_valgus_pct = np.maximum(0.0, ((ankle_span - knee_span) / ankle_span) * 100.0)
    kn_ang_l = _angle_3pt_deg(hip_l, kn_l, an_l)
    kn_ang_r = _angle_3pt_deg(hip_r, kn_r, an_r)
    squat_depth_deg = np.minimum(kn_ang_l, kn_ang_r)

    return {
        "angle": angle_name,
        "fps": fps,
        "frame_count": n,
        "duration_sec": round(n / fps, 3),
        "torso_len": torso_len,
        "shoulder_width": shoulder_width,
        "torso_abs_dx_med": float(np.median(trunk_dx)),
        "torso_abs_dy_med": float(np.median(np.abs(sh_mid[:, 1] - hip_mid[:, 1]))),
        "coords": coords,
        "wcoords": wcoords,
        "vis": vis,
        "detected_ratio": round(float(np.mean(detected_mask)), 3),
        "wrist_elev_norm": wrist_elev_norm,
        "squat_stand_norm": squat_stand_norm,
        "vertical_vel": vertical_vel,
        "wrist_center_x": wr_mid[:, 0] - sh_mid[:, 0],
        "metrics": {
            "trunk_lean_deg": trunk_lean_deg,
            "forearm_vertical_deg": forearm_vertical_deg,
            "elbow_lockout_deg": elbow_lockout_deg,
            "lr_top_asymmetry_pct": lr_top_asymmetry_pct,
            "weight_tilt_deg": weight_tilt_deg,
            "scapular_plane_flare_deg": scapular_plane_flare_deg,
            "knee_valgus_pct": knee_valgus_pct,
            "squat_depth_deg": squat_depth_deg,
        },
    }


def auto_detect_lift(
    kinematics_by_angle: dict[str, dict[str, Any]],
    lift_override: str = "auto",
) -> str:
    """
    Auto-detect lift ('ohp', 'bench', 'squat') from side-view trajectories
    (falling back to front view), unless overridden by the dashboard dropdown.
    """
    override = (lift_override or "auto").strip().lower()
    if override in ("ohp", "bench", "squat"):
        return override

    ref = kinematics_by_angle.get("side") or kinematics_by_angle.get("front")
    if not ref:
        ref = next(iter(kinematics_by_angle.values()))

    # Horizontal torso indicates flat/incline bench press
    if ref["torso_abs_dx_med"] > 1.15 * max(0.03, ref["torso_abs_dy_med"]):
        return "bench"

    wrist_p90 = float(np.percentile(ref["wrist_elev_norm"], 90))
    hip_drop = float(
        np.percentile(ref["squat_stand_norm"], 92) - np.percentile(ref["squat_stand_norm"], 8)
    )
    min_knee_deg = float(np.percentile(ref["metrics"]["squat_depth_deg"], 10))

    if wrist_p90 > 0.35 and hip_drop < 0.42:
        return "ohp"
    if hip_drop >= 0.32 and min_knee_deg < 135.0:
        return "squat"
    return "ohp"


def sync_camera_clocks(
    kinematics_by_angle: dict[str, dict[str, Any]],
    max_lag_sec: float = 2.0,
    min_corr: float = 0.30,
) -> dict[str, dict[str, Any]]:
    """
    Cross-correlate vertical velocity of secondary views against front (master clock).
    Convention:
        t_master = t_secondary + offset_sec
        t_secondary = t_master - offset_sec
    Falls back cleanly to 0.0s offset when peak correlation < min_corr (0.30).
    """
    master_angle = "front" if "front" in kinematics_by_angle else next(iter(kinematics_by_angle))
    v_master = kinematics_by_angle[master_angle]["vertical_vel"]
    fps = float(kinematics_by_angle[master_angle]["fps"])
    max_lag_frames = int(round(max_lag_sec * fps))

    sync_info: dict[str, dict[str, Any]] = {}
    for angle, kin in kinematics_by_angle.items():
        if angle == master_angle:
            sync_info[angle] = {
                "offset_sec": 0.0,
                "lag_frames": 0,
                "correlation": 1.0,
                "fallback": False,
                "master": True,
            }
            continue

        v_sec = kin["vertical_vel"]
        n_m = len(v_master)
        n_s = len(v_sec)
        best_lag = 0
        best_corr = -1.0

        for lag in range(-max_lag_frames, max_lag_frames + 1):
            # m_idx = s_idx + lag => s_idx = m_idx - lag
            m_start = max(0, lag)
            m_end = min(n_m, n_s + lag)
            overlap = m_end - m_start
            if overlap < max(12, int(0.35 * min(n_m, n_s))):
                continue
            seg_m = v_master[m_start:m_end]
            seg_s = v_sec[m_start - lag : m_end - lag]
            std_m = float(np.std(seg_m))
            std_s = float(np.std(seg_s))
            if std_m < 1e-5 or std_s < 1e-5:
                continue
            corr = float(np.corrcoef(seg_m, seg_s)[0, 1])
            if np.isfinite(corr) and corr > best_corr:
                best_corr = corr
                best_lag = lag

        if best_corr >= min_corr:
            sync_info[angle] = {
                "offset_sec": round(best_lag / fps, 4),
                "lag_frames": int(best_lag),
                "correlation": round(best_corr, 3),
                "fallback": False,
                "master": False,
            }
        else:
            sync_info[angle] = {
                "offset_sec": 0.0,
                "lag_frames": 0,
                "correlation": round(max(0.0, best_corr), 3),
                "fallback": True,
                "master": False,
            }

    return sync_info


def _resample_to_master(
    arr: np.ndarray,
    master_times: np.ndarray,
    fps_sec: float,
    offset_sec: float,
) -> np.ndarray:
    """Sample secondary curve at t_sec = t_master - offset_sec."""
    sec_times = np.arange(len(arr), dtype=np.float64) / fps_sec
    query_t = np.clip(master_times - offset_sec, 0.0, max(0.0, sec_times[-1] if len(sec_times) else 0.0))
    return np.interp(query_t, sec_times, arr)


def segment_reps_bottom_to_lockout(
    progress: np.ndarray,
    fps: float = 15.0,
    min_excursion: float = 0.22,
) -> list[dict[str, Any]]:
    """
    Segment reps on a bottom -> lockout state machine.
    Critically supports shoulder-start Overhead Press Rep 1 (where the lifter begins
    directly in the bottom rack position at t=0 and presses straight to lockout without
    a preceding eccentric lowering phase), as well as top-start Bench/Squat sets.
    """
    n = len(progress)
    if n < int(0.8 * fps):
        return []

    p_low = float(np.percentile(progress, 8))
    p_high = float(np.percentile(progress, 94))
    excursion = p_high - p_low
    if excursion < min_excursion:
        return []

    norm = np.clip((progress - p_low) / max(1e-5, excursion), -0.2, 1.25)
    vel = np.gradient(progress, 1.0 / fps)

    bottom_thresh = 0.36
    lockout_thresh = 0.66
    return_thresh = 0.44
    min_rep_frames = max(8, int(round(0.65 * fps)))

    # Determine initial state: shoulder-start (AT_BOTTOM) vs top-unrack (WAIT_FIRST_BOTTOM)
    init_window = norm[: max(2, int(round(0.25 * fps)))]
    if float(np.mean(init_window)) <= 0.50:
        state = "AT_BOTTOM"
        bottom_idx = int(np.argmin(norm[: max(2, int(round(0.35 * fps)))]))
        bottom_val = float(norm[bottom_idx])
    else:
        state = "WAIT_FIRST_BOTTOM"
        bottom_idx = 0
        bottom_val = float(norm[0])

    peak_idx = 0
    peak_val = -1.0
    raw_reps: list[tuple[int, int, int]] = []

    for i in range(n):
        val = float(norm[i])
        if state == "WAIT_FIRST_BOTTOM":
            if val <= bottom_thresh:
                state = "AT_BOTTOM"
                bottom_idx = i
                bottom_val = val
        elif state == "AT_BOTTOM":
            if val <= bottom_val + 0.03 and val <= bottom_thresh:
                if val < bottom_val:
                    bottom_val = val
                bottom_idx = i
            elif val >= lockout_thresh:
                state = "IN_LOCKOUT"
                peak_idx = i
                peak_val = val
        elif state == "IN_LOCKOUT":
            if val > peak_val + 0.005:
                peak_val = val
                peak_idx = i
            elif val <= return_thresh:
                # Find true valley where rep ends before next concentric drive
                valley_end = i
                while valley_end + 1 < n and norm[valley_end + 1] <= norm[valley_end]:
                    valley_end += 1
                if peak_idx - bottom_idx >= 3 and (
                    not raw_reps or (peak_idx - raw_reps[-1][1]) >= min_rep_frames
                ):
                    raw_reps.append((bottom_idx, peak_idx, valley_end))
                state = "AT_BOTTOM"
                bottom_idx = valley_end
                bottom_val = float(norm[valley_end])

    # Handle final rep held near lockout when recording stops
    if state == "IN_LOCKOUT" and peak_val >= lockout_thresh:
        if peak_idx - bottom_idx >= 3 and (
            not raw_reps or (peak_idx - raw_reps[-1][1]) >= min_rep_frames
        ):
            raw_reps.append((bottom_idx, peak_idx, n - 1))

    reps: list[dict[str, Any]] = []
    for r_num, (b_idx, p_idx, e_idx) in enumerate(raw_reps, start=1):
        # Refine liftoff start_idx: first step back past the upper half into the bottom half
        # so zero velocity at the peak doesn't prematurely stop the liftoff search!
        mid_search_start = p_idx
        while mid_search_start > b_idx and float(norm[mid_search_start]) > (float(norm[b_idx]) + 0.45):
            mid_search_start -= 1

        liftoff_idx = b_idx
        floor_norm = float(norm[b_idx])
        for k in range(mid_search_start, b_idx - 1, -1):
            if float(norm[k]) <= floor_norm + 0.08 or float(vel[k]) <= 0.04:
                liftoff_idx = k
                break
        if p_idx - liftoff_idx < 3:
            liftoff_idx = max(0, p_idx - 3)

        conc_dt = max(2.0 / fps, (p_idx - liftoff_idx) / fps)
        disp = max(0.05, float(progress[p_idx] - progress[liftoff_idx]))
        conc_vel = round(disp / conc_dt, 3)

        reps.append(
            {
                "rep_number": r_num,
                "bottom_idx": int(b_idx),
                "start_idx": int(liftoff_idx),
                "peak_idx": int(p_idx),
                "end_idx": int(e_idx),
                "start_sec": round(liftoff_idx / fps, 2),
                "peak_sec": round(p_idx / fps, 2),
                "end_sec": round(e_idx / fps, 2),
                "duration_sec": round(max(0.2, (e_idx - liftoff_idx) / fps), 2),
                "concentric_velocity": conc_vel,
            }
        )

    return reps


def analyse_multiview(
    detections: dict[str, dict[str, Any]],
    lift_override: str = "auto",
    set_number: int = 1,
    target_reps: Optional[int] = None,
    prior_set_summary: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """
    Step 2 (analyse):
    - Extract smoothed kinematics per camera
    - Auto-detect lift (or apply dashboard override)
    - Cross-correlate vertical velocity onto front master clock
    - Segment reps bottom -> lockout (counting Rep 1 on shoulder-start presses)
    - Score pluggable form_rules.py metrics & fatigue/danger (vel loss > 20% AND wobble > 50%, cap 300%)
    """
    kin_by_angle = {
        angle: extract_view_kinematics(det) for angle, det in detections.items()
    }
    detected_lift = auto_detect_lift(kin_by_angle, lift_override=lift_override)
    profile: ExerciseProfile = get_profile(detected_lift)

    sync_info = sync_camera_clocks(kin_by_angle)
    master_angle = "front" if "front" in kin_by_angle else next(iter(kin_by_angle))
    master_kin = kin_by_angle[master_angle]
    fps = float(master_kin["fps"])
    n_master = int(master_kin["frame_count"])
    master_times = np.arange(n_master, dtype=np.float64) / fps
    duration_sec = round(n_master / fps, 2)

    # Align all metric curves onto master timeline
    aligned_metrics: dict[str, dict[str, np.ndarray]] = {}
    aligned_progress_parts: list[np.ndarray] = []
    aligned_wobble_x_parts: list[np.ndarray] = []

    for angle, kin in kin_by_angle.items():
        offset = float(sync_info[angle]["offset_sec"])
        ang_fps = float(kin["fps"])
        aligned_metrics[angle] = {
            m_key: _resample_to_master(m_arr, master_times, ang_fps, offset)
            for m_key, m_arr in kin["metrics"].items()
        }
        prog_src = (
            kin["squat_stand_norm"]
            if detected_lift == "squat"
            else kin["wrist_elev_norm"]
        )
        if angle in ("front", "side"):
            aligned_progress_parts.append(
                _resample_to_master(prog_src, master_times, ang_fps, offset)
            )
        if angle in ("front", "top"):
            aligned_wobble_x_parts.append(
                _resample_to_master(kin["wrist_center_x"], master_times, ang_fps, offset)
            )

    if aligned_progress_parts:
        fused_progress = np.mean(np.stack(aligned_progress_parts, axis=0), axis=0)
    else:
        src = (
            master_kin["squat_stand_norm"]
            if detected_lift == "squat"
            else master_kin["wrist_elev_norm"]
        )
        fused_progress = src.copy()

    wobble_curve = (
        np.mean(np.stack(aligned_wobble_x_parts, axis=0), axis=0)
        if aligned_wobble_x_parts
        else master_kin["wrist_center_x"]
    )
    tilt_source_angle = "front" if "front" in aligned_metrics else master_angle
    tilt_curve = aligned_metrics[tilt_source_angle]["weight_tilt_deg"]

    raw_reps = segment_reps_bottom_to_lockout(fused_progress, fps=fps)

    # Compute raw wobble per rep first to establish baseline
    rep_raw_wobbles: list[float] = []
    for rep in raw_reps:
        s_i, p_i = rep["start_idx"], max(rep["start_idx"] + 2, rep["peak_idx"])
        seg_x = wobble_curve[s_i : p_i + 1]
        # Detrend linear path shift so steady diagonal camera angle isn't mistaken for tremor
        if len(seg_x) >= 3:
            t_loc = np.arange(len(seg_x), dtype=np.float64)
            poly = np.polyfit(t_loc, seg_x, 1)
            resid_x = seg_x - np.polyval(poly, t_loc)
            rms_x = float(np.sqrt(np.mean(resid_x**2)))
        else:
            rms_x = float(np.std(seg_x)) if len(seg_x) > 0 else 0.0
        tilt_std = float(np.std(tilt_curve[s_i : p_i + 1])) if p_i >= s_i else 0.0
        wobble_val = max(0.008, rms_x + 0.0025 * tilt_std)
        rep_raw_wobbles.append(wobble_val)

    early_vels = [r["concentric_velocity"] for r in raw_reps[:2]]
    baseline_vel = max(early_vels) if early_vels else 1.0
    baseline_wobble = max(0.008, min(rep_raw_wobbles[:2])) if rep_raw_wobbles else 0.01

    findings: list[FaultFinding] = []
    rep_safety_items: list[RepSafetyItem] = []
    per_rep_details: list[dict[str, Any]] = []
    worst_by_rule: dict[str, dict[str, Any]] = {}

    for idx_r, rep in enumerate(raw_reps):
        r_num = rep["rep_number"]
        s_i, p_i, e_i = rep["start_idx"], rep["peak_idx"], rep["end_idx"]
        conc_slice = slice(s_i, p_i + 1)
        peak_window = slice(max(s_i, p_i - 2), min(n_master, p_i + 3))

        vel_loss_pct = round(
            max(0.0, (baseline_vel - rep["concentric_velocity"]) / max(baseline_vel, 1e-4) * 100.0),
            1,
        )
        wobble_spike_pct = round(
            min(300.0, max(0.0, (rep_raw_wobbles[idx_r] - baseline_wobble) / baseline_wobble * 100.0)),
            1,
        )
        danger_flag = bool(vel_loss_pct > 20.0 and wobble_spike_pct > 50.0)

        rep_penalties = 0.0
        rep_tags: list[str] = []
        rep_metrics_out: dict[str, float] = {}

        for rule in profile.rules:
            avail_planes = [pl for pl in rule.planes if pl in aligned_metrics]
            if not avail_planes:
                avail_planes = [master_angle]  # fallback if single-camera test

            # Select measurement window tailored to the biomechanical phase
            if rule.key in ("elbow_lockout_deg", "lr_top_asymmetry_pct"):
                win = peak_window
            elif rule.key == "squat_depth_deg":
                win = slice(max(0, s_i - 2), min(n_master, s_i + 3))
            else:
                win = conc_slice

            plane_vals = []
            plane_worst_idx = p_i
            for pl in avail_planes:
                series = aligned_metrics[pl][rule.key][win]
                if len(series) == 0:
                    continue
                if rule.direction == "lower_is_better":
                    local_i = int(np.argmax(series))
                    val = float(series[local_i])
                else:
                    local_i = int(np.argmin(series))
                    val = float(series[local_i])
                plane_vals.append((val, win.start + local_i, pl))

            if not plane_vals:
                continue

            if rule.direction == "lower_is_better":
                measured, frame_at, primary_pl = max(plane_vals, key=lambda x: x[0])
            else:
                measured, frame_at, primary_pl = min(plane_vals, key=lambda x: x[0])

            measured = round(measured, 1)
            rep_metrics_out[rule.key] = measured
            sev = rule.evaluate(measured)

            if sev == "red":
                rep_penalties += 18.0
                rep_tags.append(rule.title)
            elif sev == "amber":
                rep_penalties += 8.0
                rep_tags.append(f"{rule.title} (mild)")

            prev_w = worst_by_rule.get(rule.key)
            is_worse = (
                prev_w is None
                or (rule.direction == "lower_is_better" and measured > prev_w["measured"])
                or (rule.direction == "higher_is_better" and measured < prev_w["measured"])
            )
            if is_worse:
                worst_by_rule[rule.key] = {
                    "rule": rule,
                    "measured": measured,
                    "severity": sev,
                    "timestamp_sec": round(frame_at / fps, 2),
                    "rep_number": r_num,
                    "planes_involved": list(rule.planes),
                    "primary_plane": primary_pl,
                }

        if danger_flag:
            rep_penalties += 12.0
            rep_tags.append("Fatigue + Wobble Risk")

        rep_score = int(round(max(35.0, min(100.0, 100.0 - rep_penalties))))
        rep_safety_items.append(
            RepSafetyItem(
                rep_number=r_num,
                start_sec=rep["start_sec"],
                peak_sec=rep["peak_sec"],
                end_sec=rep["end_sec"],
                duration_sec=rep["duration_sec"],
                concentric_velocity=rep["concentric_velocity"],
                velocity_loss_pct=vel_loss_pct,
                wobble_spike_pct=wobble_spike_pct,
                danger_flag=danger_flag,
                rep_score=rep_score,
                fault_tags=rep_tags,
            )
        )
        per_rep_details.append(
            {
                **rep,
                "velocity_loss_pct": vel_loss_pct,
                "wobble_spike_pct": wobble_spike_pct,
                "danger_flag": danger_flag,
                "rep_score": rep_score,
                "metrics": rep_metrics_out,
                "fault_tags": rep_tags,
            }
        )

    # Convert rule evaluations into ordered FaultFinding objects (red -> amber -> top green)
    sev_rank = {"red": 0, "amber": 1, "green": 2}
    sorted_evals = sorted(
        worst_by_rule.values(),
        key=lambda item: (sev_rank[item["severity"]], item["timestamp_sec"]),
    )

    for item in sorted_evals:
        rule: MetricRule = item["rule"]
        sev = item["severity"]
        val_str = f"{item['measured']}{rule.unit}"
        planes_str = " + ".join(p.upper() for p in item["planes_involved"])
        if sev == "green":
            expl = (
                f"Solid mechanics on {planes_str}: {rule.title.lower()} stayed well within target "
                f"at {val_str} ({rule.threshold_label()})."
            )
        elif sev == "amber":
            expl = (
                f"Moderate drift on Rep {item['rep_number']} ({planes_str} view): "
                f"{rule.title.lower()} reached {val_str} ({rule.threshold_label()})."
            )
        else:
            expl = (
                f"Form breakdown on Rep {item['rep_number']} ({planes_str} view): "
                f"{rule.title.lower()} hit {val_str}, exceeding safe threshold ({rule.threshold_label()})."
            )

        findings.append(
            FaultFinding(
                id=f"{rule.key}_rep_{item['rep_number']}",
                title=rule.title,
                severity=sev,
                timestamp_sec=item["timestamp_sec"],
                rep_number=item["rep_number"],
                planes_involved=item["planes_involved"],
                metric_key=rule.key,
                measured_value=val_str,
                rule_threshold=rule.threshold_label(),
                explanation=expl,
                fix_cue=rule.fix_cue,
            )
        )

    # Overall score & safety report
    if rep_safety_items:
        overall_score = int(round(float(np.mean([r.rep_score for r in rep_safety_items]))))
    else:
        overall_score = 0

    max_vel_loss = max((r.velocity_loss_pct for r in rep_safety_items), default=0.0)
    max_wobble = max((r.wobble_spike_pct for r in rep_safety_items), default=0.0)
    failure_risk = any(r.danger_flag for r in rep_safety_items)
    fatigue_detected = any(r.velocity_loss_pct > 20.0 for r in rep_safety_items)

    if failure_risk:
        danger_reps = [str(r.rep_number) for r in rep_safety_items if r.danger_flag]
        safety_summary = (
            f"Spotter alert on Rep {', '.join(danger_reps)}: concentric speed dropped "
            f"{max_vel_loss:.1f}% (>20%) with {max_wobble:.1f}% lateral wobble spike (>50%). "
            f"Rack weight or drop load next set."
        )
    elif fatigue_detected:
        safety_summary = (
            f"Concentric velocity slowed by {max_vel_loss:.1f}% on later reps, "
            f"but path stability held ({max_wobble:.1f}% wobble)."
        )
    elif rep_safety_items:
        safety_summary = (
            f"Clean bar speed and control across all {len(rep_safety_items)} reps "
            f"(max speed drop {max_vel_loss:.1f}%, wobble {max_wobble:.1f}%)."
        )
    else:
        safety_summary = "No complete bottom-to-lockout reps detected in this clip."

    safety_report = SafetyReport(
        failure_risk=failure_risk,
        fatigue_detected=fatigue_detected,
        max_velocity_loss_pct=max_vel_loss,
        max_wobble_spike_pct=max_wobble,
        summary=safety_summary,
        reps=rep_safety_items,
    )

    # Build 1-phone vs 3-phone Proof Comparison
    single_caught: list[str] = []
    three_caught: list[str] = []
    missed_items: list[MissedFaultItem] = []

    for item in sorted_evals:
        if item["severity"] not in ("red", "amber"):
            continue
        rule = item["rule"]
        label = f"{rule.title} ({item['measured']}{rule.unit} · Rep {item['rep_number']})"
        three_caught.append(label)
        if "front" in rule.planes:
            single_caught.append(label)
        else:
            caught_plane = item["planes_involved"][0]
            missed_items.append(
                MissedFaultItem(
                    title=rule.title,
                    caught_by_plane=caught_plane,
                    timestamp_sec=item["timestamp_sec"],
                    measured_value=f"{item['measured']}{rule.unit}",
                    why_front_missed=rule.single_phone_blindspot
                    or f"Requires orthogonal {caught_plane.upper()} plane perspective.",
                )
            )

    single_score_est = min(100, overall_score + 12 * len(missed_items))
    proof_comparison = ProofComparison(
        single_phone_score_estimate=single_score_est,
        three_phone_score=overall_score,
        single_phone_caught=single_caught,
        three_phones_caught=three_caught,
        missed_by_single_phone=missed_items,
    )

    # Select top watch cue from highest-priority fault (or danger alert)
    top_fault = next((item for item in sorted_evals if item["severity"] in ("red", "amber")), None)
    if failure_risk:
        watch_cue = clamp_watch_cue(
            WatchCue(
                headline="Fatigue—rack safe",
                cue_text="Speed dropped with high wobble; rest full 2m or reduce weight.",
                priority="critical",
            )
        )
    elif top_fault:
        r_top: MetricRule = top_fault["rule"]
        watch_cue = clamp_watch_cue(
            WatchCue(
                headline=r_top.watch_headline,
                cue_text=r_top.watch_cue,
                priority="warning" if top_fault["severity"] == "red" else "info",
            )
        )
    else:
        watch_cue = clamp_watch_cue(
            WatchCue(
                headline="Crisp set",
                cue_text="Great stack and lockout—keep ribs down and repeat.",
                priority="info",
            )
        )

    # Compare vs prior set if available
    vs_prev: Optional[str] = None
    if prior_set_summary:
        prev_score = prior_set_summary.get("overall_score")
        prev_num = prior_set_summary.get("set_number", set_number - 1)
        if prev_score is not None:
            delta = overall_score - int(prev_score)
            sign = f"+{delta}" if delta >= 0 else str(delta)
            vs_prev = (
                f"Set {set_number} vs Set {prev_num}: form score {overall_score}/100 "
                f"({sign} pts vs Set {prev_num}'s {prev_score}/100)."
            )

    # Frame-by-frame compact 3D skeleton for rotatable 3D tab (sampled at 15 fps)
    skeleton_3d_frames = _build_fused_3d_skeleton(
        kin_by_angle, sync_info, master_times
    )

    telemetry = {
        "set_number": set_number,
        "detected_lift": detected_lift,
        "display_name": profile.display_name,
        "default_equipment": profile.default_equipment,
        "target_reps": target_reps,
        "rep_count": len(raw_reps),
        "duration_sec": duration_sec,
        "fps": fps,
        "overall_score": overall_score,
        "sync": sync_info,
        "reps": per_rep_details,
        "findings": [f.model_dump() for f in findings],
        "safety": safety_report.model_dump(),
        "next_set_watch_cue": watch_cue.model_dump(),
        "proof_comparison": proof_comparison.model_dump(),
        "vs_previous_set": vs_prev,
        "dos": list(profile.dos),
        "donts": list(profile.donts),
    }

    cv_full = {
        "telemetry": telemetry,
        "master_angle": master_angle,
        "frame_count": n_master,
        "fps": fps,
        "aligned_metrics": {
            ang: {k: [round(float(v), 2) for v in arr] for k, arr in mdict.items()}
            for ang, mdict in aligned_metrics.items()
        },
        "skeleton_3d": skeleton_3d_frames,
    }

    return {
        "telemetry": telemetry,
        "cv_full": cv_full,
        "kinematics_by_angle": kin_by_angle,
        "aligned_metrics": aligned_metrics,
        "sync": sync_info,
    }


def _build_fused_3d_skeleton(
    kin_by_angle: dict[str, dict[str, Any]],
    sync_info: dict[str, dict[str, Any]],
    master_times: np.ndarray,
) -> list[dict[str, Any]]:
    """
    Reconstruct clean 13-keypoint 3D coordinates (X from front, Y vertical fused, Z depth from side)
    for the interactive 3D pose viewer on /result.
    """
    key_indices = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]
    master_angle = "front" if "front" in kin_by_angle else next(iter(kin_by_angle))
    f_kin = kin_by_angle.get("front", kin_by_angle[master_angle])
    s_kin = kin_by_angle.get("side")

    f_coords = f_kin["coords"]
    f_fps = float(f_kin["fps"])
    f_off = float(sync_info.get("front", sync_info[master_angle])["offset_sec"])

    s_coords = s_kin["coords"] if s_kin else None
    s_fps = float(s_kin["fps"]) if s_kin else f_fps
    s_off = float(sync_info["side"]["offset_sec"]) if s_kin and "side" in sync_info else 0.0

    frames_3d: list[dict[str, Any]] = []
    for m_i, t_m in enumerate(master_times):
        f_idx = int(np.clip(round((t_m - f_off) * f_fps), 0, f_coords.shape[1] - 1))
        s_idx = (
            int(np.clip(round((t_m - s_off) * s_fps), 0, s_coords.shape[1] - 1))
            if s_coords is not None
            else f_idx
        )
        hip_cx = 0.5 * (f_coords[23, f_idx, 0] + f_coords[24, f_idx, 0])
        hip_cy = 0.5 * (f_coords[23, f_idx, 1] + f_coords[24, f_idx, 1])
        hip_cz = (
            0.5 * (s_coords[23, s_idx, 0] + s_coords[24, s_idx, 0])
            if s_coords is not None
            else 0.5
        )
        joints: dict[str, list[float]] = {}
        for k_i in key_indices:
            x = float(f_coords[k_i, f_idx, 0] - hip_cx)
            y = float(-(f_coords[k_i, f_idx, 1] - hip_cy))  # +Y upward
            if s_coords is not None:
                z = float(s_coords[k_i, s_idx, 0] - hip_cz)
            else:
                z = float(f_coords[k_i, f_idx, 2])
            joints[str(k_i)] = [round(x, 4), round(y, 4), round(z, 4)]
        frames_3d.append({"t": round(float(t_m), 3), "joints": joints})
    return frames_3d
