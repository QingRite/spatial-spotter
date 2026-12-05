from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np
from scipy.ndimage import median_filter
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


_TWIN_LANDMARK: dict[int, int] = {
    7: 8,
    8: 7,
    11: 12,
    12: 11,
    13: 14,
    14: 13,
    15: 16,
    16: 15,
    23: 24,
    24: 23,
    25: 26,
    26: 25,
    27: 28,
    28: 27,
}

_KEY_JOINT_LABELS: dict[int, str] = {
    11: "left_shoulder",
    12: "right_shoulder",
    13: "left_elbow",
    14: "right_elbow",
    15: "left_wrist",
    16: "right_wrist",
    23: "left_hip",
    24: "right_hip",
    25: "left_knee",
    26: "right_knee",
}


def _vis_weighted_mid(
    l_pts: np.ndarray,
    r_pts: np.ndarray,
    vis_l: np.ndarray,
    vis_r: np.ndarray,
    min_vis: float = 0.25,
) -> np.ndarray:
    """
    Visibility-weighted midpoint of paired L/R landmarks.
    On side profiles where the far-side limb is occluded (vis < 0.25), automatically
    locks onto the visible near-side limb instead of averaging with an occluded prediction.
    """
    wl = np.where(vis_l >= min_vis, vis_l, 0.0)
    wr = np.where(vis_r >= min_vis, vis_r, 0.0)
    w_sum = wl + wr
    both_low = w_sum <= 1e-6
    wl = np.where(both_low, 0.5, wl / np.where(both_low, 1.0, w_sum))
    wr = np.where(both_low, 0.5, wr / np.where(both_low, 1.0, w_sum))
    return l_pts * wl[:, None] + r_pts * wr[:, None]


def _interp_and_smooth(
    arr: np.ndarray,
    valid: np.ndarray,
    smooth_win: int = 5,
    fallback_val: float = 0.5,
) -> np.ndarray:
    n = len(arr)
    if n == 0:
        return arr
    out = arr.astype(np.float64).copy()
    idx = np.arange(n)
    if np.any(valid):
        out[~valid] = np.interp(idx[~valid], idx[valid], out[valid])
    else:
        out[:] = fallback_val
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

    raw_coords = coords.copy()
    raw_wcoords = wcoords.copy()
    valid_masks = [detected_mask & (vis[lm_i] >= 0.25) for lm_i in range(33)]

    for lm_i in range(33):
        valid = valid_masks[lm_i]
        if np.any(valid):
            for c_i in range(3):
                coords[lm_i, :, c_i] = _interp_and_smooth(raw_coords[lm_i, :, c_i], valid, smooth_win=5, fallback_val=0.5 if c_i < 2 else 0.0)
                wcoords[lm_i, :, c_i] = _interp_and_smooth(raw_wcoords[lm_i, :, c_i], valid, smooth_win=5, fallback_val=0.0)
        else:
            # Never snap occluded limbs to (0, 0)! Fall back to visible contralateral twin
            # (common on 90° side views) or raw MediaPipe predictions.
            twin_i = _TWIN_LANDMARK.get(lm_i)
            if twin_i is not None and np.any(valid_masks[twin_i]):
                for c_i in range(3):
                    coords[lm_i, :, c_i] = _interp_and_smooth(raw_coords[twin_i, :, c_i], valid_masks[twin_i], smooth_win=5, fallback_val=0.5 if c_i < 2 else 0.0)
                    wcoords[lm_i, :, c_i] = _interp_and_smooth(raw_wcoords[twin_i, :, c_i], valid_masks[twin_i], smooth_win=5, fallback_val=0.0)
            elif np.any(detected_mask):
                for c_i in range(3):
                    coords[lm_i, :, c_i] = _interp_and_smooth(raw_coords[lm_i, :, c_i], detected_mask, smooth_win=5, fallback_val=0.5 if c_i < 2 else 0.0)
                    wcoords[lm_i, :, c_i] = _interp_and_smooth(raw_wcoords[lm_i, :, c_i], detected_mask, smooth_win=5, fallback_val=0.0)
            else:
                coords[lm_i, :, 0] = 0.5
                coords[lm_i, :, 1] = 0.5
                coords[lm_i, :, 2] = 0.0
                wcoords[lm_i, :, :] = 0.0

    nose = coords[0, :, :2]
    ear_l, ear_r = coords[7, :, :2], coords[8, :, :2]
    sh_l, sh_r = coords[11, :, :2], coords[12, :, :2]
    el_l, el_r = coords[13, :, :2], coords[14, :, :2]
    wr_l, wr_r = coords[15, :, :2], coords[16, :, :2]
    hip_l, hip_r = coords[23, :, :2], coords[24, :, :2]
    kn_l, kn_r = coords[25, :, :2], coords[26, :, :2]
    an_l, an_r = coords[27, :, :2], coords[28, :, :2]

    ear_vis_ok = float(np.mean(np.maximum(vis[7], vis[8]))) > 0.30
    ear_mid = _vis_weighted_mid(ear_l, ear_r, vis[7], vis[8]) if ear_vis_ok else nose
    sh_mid = _vis_weighted_mid(sh_l, sh_r, vis[11], vis[12])
    el_mid = _vis_weighted_mid(el_l, el_r, vis[13], vis[14])
    wr_mid = _vis_weighted_mid(wr_l, wr_r, vis[15], vis[16])
    hip_mid = _vis_weighted_mid(hip_l, hip_r, vis[23], vis[24])
    kn_mid = _vis_weighted_mid(kn_l, kn_r, vis[25], vis[26])
    an_mid = _vis_weighted_mid(an_l, an_r, vis[27], vis[28])

    occluded_joints = [
        label
        for j_idx, label in _KEY_JOINT_LABELS.items()
        if float(np.median(vis[j_idx])) < 0.30
    ]
    mean_upper_vis = round(
        float(np.mean([np.mean(vis[j]) for j in (11, 12, 13, 14, 15, 16, 23, 24)])),
        3,
    )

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

    # 2) Forearm vertical stack split into #3 Inward (A-frame) vs #4 Outward (V/Y-flare)
    mid_x = sh_mid[:, 0]
    sign_l = np.where(mid_x >= el_l[:, 0], 1.0, -1.0)
    sign_r = np.where(mid_x >= el_r[:, 0], 1.0, -1.0)
    inward_dx_l = (wr_l[:, 0] - el_l[:, 0]) * sign_l
    inward_dx_r = (wr_r[:, 0] - el_r[:, 0]) * sign_r
    dy_l = np.maximum(1e-4, el_l[:, 1] - wr_l[:, 1])
    dy_r = np.maximum(1e-4, el_r[:, 1] - wr_r[:, 1])

    forearm_inward_deg = 0.5 * (
        np.degrees(np.arctan2(np.maximum(0.0, inward_dx_l), dy_l))
        + np.degrees(np.arctan2(np.maximum(0.0, inward_dx_r), dy_r))
    )
    forearm_outward_deg = 0.5 * (
        np.degrees(np.arctan2(np.maximum(0.0, -inward_dx_l), dy_l))
        + np.degrees(np.arctan2(np.maximum(0.0, -inward_dx_r), dy_r))
    )
    fa_l_deg = np.degrees(np.arctan2(np.abs(wr_l[:, 0] - el_l[:, 0]), dy_l))
    fa_r_deg = np.degrees(np.arctan2(np.abs(wr_r[:, 0] - el_r[:, 0]), dy_r))
    forearm_vertical_deg = 0.5 * (fa_l_deg + fa_r_deg)

    # 3) Elbow extension / lockout angle & L/R top elbow asymmetry (#5b)
    el_ang_l = _angle_3pt_deg(sh_l, el_l, wr_l)
    el_ang_r = _angle_3pt_deg(sh_r, el_r, wr_r)
    top_elbow_asymmetry_deg = np.abs(el_ang_l - el_ang_r)
    angle_name = detection.get("angle", "front")
    if angle_name == "side":
        mean_vis_l = float(np.mean(vis[13] + vis[15]))
        mean_vis_r = float(np.mean(vis[14] + vis[16]))
        elbow_lockout_deg = el_ang_l if mean_vis_l >= mean_vis_r else el_ang_r
        forearm_vertical_deg = fa_l_deg if mean_vis_l >= mean_vis_r else fa_r_deg
    else:
        elbow_lockout_deg = 0.5 * (el_ang_l + el_ang_r)

    # 4) L/R wrist height asymmetry & bar/weight tilt angle (#5a) & top clash distance (#13)
    lr_top_asymmetry_pct = (np.abs(wr_l[:, 1] - wr_r[:, 1]) / shoulder_width) * 100.0
    wrist_span_x = np.maximum(0.04, np.abs(wr_r[:, 0] - wr_l[:, 0]))
    weight_tilt_deg = np.degrees(np.arctan2(np.abs(wr_l[:, 1] - wr_r[:, 1]), wrist_span_x))
    top_clash_min_dist_pct = (np.abs(wr_r[:, 0] - wr_l[:, 0]) / shoulder_width) * 100.0

    # 5) Side-view sagittal facing direction for #8 Anterior, #9 Posterior, #10 Head forward
    knee_dir = float(np.median(kn_mid[:, 0] - hip_mid[:, 0]))
    nose_dir = float(np.median(nose[:, 0] - sh_mid[:, 0]))
    facing_sign = 1.0 if (knee_dir if abs(knee_dir) > 0.02 else nose_dir) >= 0.0 else -1.0

    signed_wr_fwd_pct = ((wr_mid[:, 0] - sh_mid[:, 0]) * facing_sign / torso_len) * 100.0
    anterior_lockout_offset_pct = np.maximum(0.0, signed_wr_fwd_pct)
    posterior_lockout_offset_pct = np.maximum(0.0, -signed_wr_fwd_pct)

    head_forward_proxy_pct = np.maximum(
        0.0, ((ear_mid[:, 0] - sh_mid[:, 0]) * facing_sign / torso_len) * 100.0
    )

    # 6) Shrugging into ears proxy (#11): only valid when ear landmark sits genuinely above shoulder
    raw_neck_gap = sh_mid[:, 1] - ear_mid[:, 1]
    if float(np.median(raw_neck_gap)) >= 0.04:
        neck_gap = np.maximum(0.01, raw_neck_gap)
        neck_gap_base = float(max(0.04, np.percentile(neck_gap, 85)))
        shrug_ear_shoulder_drop_pct = np.maximum(
            0.0, ((neck_gap_base - neck_gap) / neck_gap_base) * 100.0
        )
    else:
        shrug_ear_shoulder_drop_pct = np.zeros(n, dtype=np.float64)

    # 7) Knee kick momentum (#12): upward knee vertical velocity (torso-lengths/sec)
    knee_kick_vel_spike = np.maximum(0.0, -np.gradient(kn_mid[:, 1], dt) / torso_len)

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

    # Apply 5-frame rolling median filter to angle/offset series to reject single-frame MediaPipe spikes
    def _med(arr: np.ndarray, size: int = 5) -> np.ndarray:
        if len(arr) < 3:
            return arr
        k = min(size, len(arr) if len(arr) % 2 == 1 else max(1, len(arr) - 1))
        return median_filter(arr, size=k, mode="nearest") if k >= 3 else arr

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
        "tracking_quality": {
            "detected_ratio": round(float(np.mean(detected_mask)), 3),
            "mean_upper_body_vis": mean_upper_vis,
            "occluded_joints": occluded_joints,
        },
        "wrist_elev_norm": wrist_elev_norm,
        "squat_stand_norm": squat_stand_norm,
        "vertical_vel": vertical_vel,
        "wrist_center_x": wr_mid[:, 0] - sh_mid[:, 0],
        "metrics": {
            "trunk_lean_deg": _med(trunk_lean_deg, 5),
            "forearm_vertical_deg": _med(forearm_vertical_deg, 5),
            "forearm_inward_deg": _med(forearm_inward_deg, 5),
            "forearm_outward_deg": _med(forearm_outward_deg, 5),
            "elbow_lockout_deg": _med(elbow_lockout_deg, 5),
            "shallow_rep_elbow_deg": _med(elbow_lockout_deg, 5),
            "top_elbow_asymmetry_deg": _med(top_elbow_asymmetry_deg, 5),
            "lr_top_asymmetry_pct": _med(lr_top_asymmetry_pct, 5),
            "weight_tilt_deg": _med(weight_tilt_deg, 5),
            "scapular_plane_flare_deg": _med(scapular_plane_flare_deg, 5),
            "anterior_lockout_offset_pct": _med(anterior_lockout_offset_pct, 5),
            "posterior_lockout_offset_pct": _med(posterior_lockout_offset_pct, 5),
            "head_forward_proxy_pct": _med(head_forward_proxy_pct, 5),
            "shrug_ear_shoulder_drop_pct": _med(shrug_ear_shoulder_drop_pct, 5),
            "knee_kick_vel_spike": _med(knee_kick_vel_spike, 3),
            "top_clash_min_dist_pct": _med(top_clash_min_dist_pct, 5),
            "knee_valgus_pct": _med(knee_valgus_pct, 5),
            "squat_depth_deg": _med(squat_depth_deg, 5),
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


def _rule_frame_visibility(rule_key: str, angle: str, vis: np.ndarray) -> np.ndarray:
    """
    Return per-frame visibility confidence [0..1] for the exact joints required by `rule_key`
    on camera `angle`. Used to strictly exclude frames/cameras with occluded joints (vis < 0.60).
    """
    n = vis.shape[1]
    l_arm = np.minimum(np.minimum(vis[11], vis[13]), vis[15])
    r_arm = np.minimum(np.minimum(vis[12], vis[14]), vis[16])
    both_arms = np.minimum(l_arm, r_arm)
    best_arm = np.maximum(l_arm, r_arm)
    l_torso = np.minimum(vis[11], vis[23])
    r_torso = np.minimum(vis[12], vis[24])
    best_torso = np.maximum(l_torso, r_torso)
    both_wrists = np.minimum(vis[15], vis[16])
    both_shoulders = np.minimum(vis[11], vis[12])
    both_elbows = np.minimum(vis[13], vis[14])

    if rule_key == "trunk_lean_deg":
        return best_torso if angle == "side" else np.minimum(l_torso, r_torso)
    if rule_key in ("elbow_lockout_deg", "shallow_rep_elbow_deg"):
        if angle == "side":
            # Must match the nearer arm chosen in extract_view_kinematics
            mean_vis_l = float(np.mean(vis[13] + vis[15]))
            mean_vis_r = float(np.mean(vis[14] + vis[16]))
            return l_arm if mean_vis_l >= mean_vis_r else r_arm
        return both_arms
    if rule_key in ("weight_tilt_deg", "top_clash_min_dist_pct", "lr_top_asymmetry_pct"):
        return both_wrists
    if rule_key == "top_elbow_asymmetry_deg":
        return both_arms
    if rule_key in ("forearm_inward_deg", "forearm_outward_deg", "forearm_vertical_deg"):
        return np.minimum(both_elbows, both_wrists)
    if rule_key == "scapular_plane_flare_deg":
        return np.minimum(both_shoulders, both_elbows)
    if rule_key in ("anterior_lockout_offset_pct", "posterior_lockout_offset_pct"):
        return best_arm
    if rule_key == "head_forward_proxy_pct":
        head_v = np.maximum(np.maximum(vis[7], vis[8]), vis[0])
        return np.minimum(head_v, np.maximum(vis[11], vis[12]))
    if rule_key == "shrug_ear_shoulder_drop_pct":
        head_v = np.maximum(np.maximum(vis[7], vis[8]), vis[0])
        return np.minimum(head_v, both_shoulders)
    if rule_key == "knee_kick_vel_spike":
        return np.maximum(vis[25], vis[26])
    if rule_key == "knee_valgus_pct":
        return np.minimum(np.minimum(vis[25], vis[26]), np.minimum(vis[27], vis[28]))
    if rule_key == "squat_depth_deg":
        l_leg = np.minimum(np.minimum(vis[23], vis[25]), vis[27])
        r_leg = np.minimum(np.minimum(vis[24], vis[26]), vis[28])
        return np.maximum(l_leg, r_leg)
    return np.ones(n, dtype=np.float64)


def _longest_true_run_center(mask: np.ndarray) -> tuple[int, int]:
    """Return (longest_run_len, center_index_of_longest_run) for a 1D boolean array."""
    best_len = 0
    best_start = 0
    cur_len = 0
    cur_start = 0
    for i, flag in enumerate(mask):
        if flag:
            if cur_len == 0:
                cur_start = i
            cur_len += 1
            if cur_len > best_len:
                best_len = cur_len
                best_start = cur_start
        else:
            cur_len = 0
    return best_len, best_start + (best_len // 2)


def _evaluate_sustained_series(
    series: np.ndarray,
    valid_mask: np.ndarray,
    rule: MetricRule,
    fps: float,
    is_snapshot_win: bool = False,
) -> Optional[tuple[float, str, int, int]]:
    """
    Evaluate a window of a metric curve requiring a sustained violation (~250-300 ms / >=20% of window)
    instead of tripping on a single jittery frame.
    Returns (measured_val, severity, local_idx, sustained_frames) or None if insufficient valid frames.
    """
    n_win = len(series)
    valid_count = int(np.sum(valid_mask))
    if n_win == 0 or valid_count < 2 or (valid_count / n_win) < 0.45:
        return None

    if rule.key == "shallow_rep_elbow_deg":
        # Deepest angle reached at bottom (20th percentile of valid bottom frames ignores 1-frame spike)
        valid_vals = series[valid_mask]
        measured = float(np.percentile(valid_vals, 20))
        sev = rule.evaluate(measured)
        local_i = int(np.where(valid_mask)[0][len(valid_vals) // 2])
        return round(measured, 1), sev, local_i, valid_count

    if is_snapshot_win:
        min_sustained = max(2, min(valid_count, 3))
    else:
        min_sustained = max(
            3,
            min(
                valid_count,
                max(int(round(0.25 * fps)), int(round(0.20 * n_win))),
            ),
        )

    if rule.direction == "lower_is_better":
        red_mask = valid_mask & (series > rule.amber_limit)
        amber_or_red_mask = valid_mask & (series > rule.green_limit)
    else:
        red_mask = valid_mask & (series < rule.amber_limit)
        amber_or_red_mask = valid_mask & (series < rule.green_limit)

    red_run, red_center = _longest_true_run_center(red_mask)
    red_total = int(np.sum(red_mask))
    if red_run >= min_sustained or red_total >= min_sustained + 1:
        val = float(np.median(series[red_mask]))
        return round(val, 1), "red", red_center, max(red_run, red_total)

    amb_run, amb_center = _longest_true_run_center(amber_or_red_mask)
    amb_total = int(np.sum(amber_or_red_mask))
    if amb_run >= min_sustained or amb_total >= min_sustained + 1:
        val = float(np.median(series[amber_or_red_mask]))
        return round(val, 1), "amber", amb_center, max(amb_run, amb_total)

    # Sustained green: report robust median across valid frames
    valid_indices = np.where(valid_mask)[0]
    val = float(np.median(series[valid_mask]))
    return round(val, 1), "green", int(valid_indices[len(valid_indices) // 2]), valid_count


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

    # Align all metric curves and visibility masks onto master timeline
    aligned_metrics: dict[str, dict[str, np.ndarray]] = {}
    aligned_vis: dict[str, np.ndarray] = {}
    aligned_progress_parts: list[np.ndarray] = []
    aligned_wobble_x_parts: list[np.ndarray] = []

    for angle, kin in kin_by_angle.items():
        offset = float(sync_info[angle]["offset_sec"])
        ang_fps = float(kin["fps"])
        aligned_metrics[angle] = {
            m_key: _resample_to_master(m_arr, master_times, ang_fps, offset)
            for m_key, m_arr in kin["metrics"].items()
        }
        vis_resampled = np.zeros((33, n_master), dtype=np.float64)
        for j_i in range(33):
            vis_resampled[j_i] = _resample_to_master(kin["vis"][j_i], master_times, ang_fps, offset)
        aligned_vis[angle] = vis_resampled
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

    fused_vel = np.gradient(fused_progress, 1.0 / max(1.0, fps))
    min_vis_for_scoring = 0.60

    for idx_r, rep in enumerate(raw_reps):
        r_num = rep["rep_number"]
        b_i, s_i, p_i, e_i = rep["bottom_idx"], rep["start_idx"], rep["peak_idx"], rep["end_idx"]

        # Trim first/last 15% of concentric phase to avoid setup/rest false alarms (e.g. 0.1s)
        conc_len = max(1, p_i - s_i)
        trim = min(max(1, int(round(0.15 * conc_len))), max(0, (conc_len - 3) // 2))
        conc_start = min(p_i, s_i + trim)
        conc_end = max(conc_start + 1, p_i - trim + 1)
        conc_slice = slice(conc_start, min(n_master, conc_end))

        peak_window = slice(max(s_i + 1, p_i - 2), min(n_master, p_i + 3))
        # Evaluate bottom depth on active rep reversal (avoid idle t=0 setup frame on Rep 1)
        depth_anchor = e_i if (r_num == 1 and b_i < int(0.35 * fps) and e_i < n_master - 2) else b_i
        bottom_window = slice(max(0, depth_anchor - 2), min(n_master, depth_anchor + 3))
        kick_window = slice(max(0, s_i - 3), min(n_master, s_i + 3))

        # Fault #14 Dropping & bouncing: eccentric peak speed / concentric peak speed ratio
        conc_peak_v = max(0.08, float(np.max(fused_vel[s_i : p_i + 1])) if p_i >= s_i else 0.1)
        ecc_peak_v = max(0.0, float(-np.min(fused_vel[p_i : e_i + 1])) if e_i > p_i else 0.0)
        ecc_bounce_ratio = round(ecc_peak_v / conc_peak_v, 2)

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
        rep_metrics_out: dict[str, float] = {"eccentric_bounce_ratio": ecc_bounce_ratio}
        rep_rule_results: dict[str, dict[str, Any]] = {}

        for rule in profile.rules:
            if rule.direction == "visual_only":
                # Owned by Gemini visual rubric (e.g. #15 Wrists bent back)
                continue

            if rule.key == "eccentric_bounce_ratio":
                measured = ecc_bounce_ratio
                sev = rule.evaluate(measured)
                frame_at = min(n_master - 1, e_i)
                primary_pl = "side" if "side" in aligned_metrics else master_angle
                sustained_f = 4
                conf_vis = 0.9
            else:
                avail_planes = [pl for pl in rule.planes if pl in aligned_metrics]
                if not avail_planes:
                    continue

                # Restrict strictly sagittal/overhead/bilateral/coronal metrics to unforeshortened planes
                if rule.key in (
                    "trunk_lean_deg",
                    "anterior_lockout_offset_pct",
                    "posterior_lockout_offset_pct",
                    "head_forward_proxy_pct",
                ) and "side" in aligned_metrics:
                    avail_planes = ["side"]
                elif rule.key == "scapular_plane_flare_deg" and "top" in aligned_metrics:
                    avail_planes = ["top"]
                elif rule.key in ("elbow_lockout_deg", "shallow_rep_elbow_deg"):
                    # Overhead TOP camera severely foreshortens vertical elbow extension -> exclude top
                    avail_planes = [pl for pl in avail_planes if pl in ("front", "side")]
                elif rule.key in ("weight_tilt_deg", "top_elbow_asymmetry_deg", "top_clash_min_dist_pct"):
                    avail_planes = [pl for pl in avail_planes if pl in ("front", "top")]

                is_snapshot = rule.key in (
                    "elbow_lockout_deg",
                    "top_elbow_asymmetry_deg",
                    "anterior_lockout_offset_pct",
                    "posterior_lockout_offset_pct",
                    "shrug_ear_shoulder_drop_pct",
                    "top_clash_min_dist_pct",
                    "shallow_rep_elbow_deg",
                    "squat_depth_deg",
                    "knee_kick_vel_spike",
                )
                if rule.key in (
                    "elbow_lockout_deg",
                    "top_elbow_asymmetry_deg",
                    "anterior_lockout_offset_pct",
                    "posterior_lockout_offset_pct",
                    "shrug_ear_shoulder_drop_pct",
                    "top_clash_min_dist_pct",
                ):
                    win = peak_window
                elif rule.key == "trunk_lean_deg":
                    # Lumbar arch peaks from mid-drive through lockout; keep early setup trimmed!
                    win = slice(conc_start, min(n_master, p_i + 2))
                elif rule.key in ("shallow_rep_elbow_deg", "squat_depth_deg"):
                    win = bottom_window
                elif rule.key == "knee_kick_vel_spike":
                    win = kick_window
                else:
                    win = conc_slice

                plane_evals = []
                for pl in avail_planes:
                    if rule.key not in aligned_metrics[pl]:
                        continue
                    series = aligned_metrics[pl][rule.key][win]
                    if len(series) < 2:
                        continue

                    # Strict occlusion exclusion: require required joints vis >= 0.60
                    req_vis = _rule_frame_visibility(rule.key, pl, aligned_vis[pl])[win]
                    vis_mask = req_vis >= min_vis_for_scoring

                    # Active movement gate on concentric rules so setup/rest frames never fire
                    if not is_snapshot:
                        active_vel = fused_vel[win] >= 0.06
                        if int(np.sum(vis_mask & active_vel)) >= 3:
                            vis_mask = vis_mask & active_vel

                    ev = _evaluate_sustained_series(
                        series, vis_mask, rule, fps=fps, is_snapshot_win=is_snapshot
                    )
                    if ev is None:
                        continue
                    val_p, sev_p, loc_i, sust_f = ev
                    mean_v = float(np.mean(req_vis[vis_mask])) if np.any(vis_mask) else 0.0
                    plane_evals.append((val_p, sev_p, win.start + loc_i, pl, sust_f, mean_v))

                if not plane_evals:
                    # All candidate cameras had occluded joints (vis < 0.60) -> do NOT score!
                    continue

                # Pick highest-confidence unoccluded plane (preferring worst confirmed severity if tied)
                sev_ord = {"red": 2, "amber": 1, "green": 0}
                if rule.key == "shallow_rep_elbow_deg":
                    measured, sev, frame_at, primary_pl, sustained_f, conf_vis = min(
                        plane_evals, key=lambda x: x[0]
                    )
                else:
                    measured, sev, frame_at, primary_pl, sustained_f, conf_vis = max(
                        plane_evals, key=lambda x: (sev_ord[x[1]], x[5], x[4])
                    )

            rep_metrics_out[rule.key] = measured
            rep_rule_results[rule.key] = {
                "rule": rule,
                "measured": measured,
                "severity": sev,
                "frame_at": frame_at,
                "primary_pl": primary_pl,
                "sustained_f": sustained_f,
                "conf_vis": conf_vis,
            }

        # Prevent contradictory forearm inward + outward alerts on the same rep
        if "forearm_inward_deg" in rep_rule_results and "forearm_outward_deg" in rep_rule_results:
            in_r = rep_rule_results["forearm_inward_deg"]
            out_r = rep_rule_results["forearm_outward_deg"]
            if in_r["severity"] != "green" and out_r["severity"] != "green":
                if (in_r["sustained_f"], in_r["measured"]) >= (out_r["sustained_f"], out_r["measured"]):
                    out_r["severity"] = "green"
                else:
                    in_r["severity"] = "green"

        for r_key, res_item in rep_rule_results.items():
            rule = res_item["rule"]
            sev = res_item["severity"]
            measured = res_item["measured"]
            frame_at = res_item["frame_at"]
            primary_pl = res_item["primary_pl"]
            sustained_f = res_item["sustained_f"]
            conf_vis = res_item["conf_vis"]

            if sev == "red":
                rep_penalties += 14.0
                rep_tags.append(rule.title)
            elif sev == "amber":
                rep_penalties += 6.0
                rep_tags.append(f"{rule.title} (mild)")

            sev_ord = {"red": 2, "amber": 1, "green": 0}
            prev_w = worst_by_rule.get(r_key)
            is_worse = (
                prev_w is None
                or sev_ord[sev] > sev_ord[prev_w["severity"]]
                or (
                    sev == prev_w["severity"]
                    and (
                        (rule.direction == "lower_is_better" and measured > prev_w["measured"])
                        or (rule.direction == "higher_is_better" and measured < prev_w["measured"])
                    )
                )
            )
            if is_worse:
                worst_by_rule[r_key] = {
                    "rule": rule,
                    "measured": measured,
                    "severity": sev,
                    "timestamp_sec": round(frame_at / fps, 2),
                    "rep_number": r_num,
                    "planes_involved": [primary_pl] + [p for p in rule.planes if p != primary_pl and p in aligned_metrics],
                    "primary_plane": primary_pl,
                    "sustained_frames": sustained_f,
                    "confidence_vis": round(conf_vis, 2),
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

    # Convert rule evaluations into ordered FaultFinding objects:
    # Prioritize confirmed cv_and_gemini core faults over proxy heuristics, and cap at Top 3
    sev_rank = {"red": 0, "amber": 1, "green": 2}
    owner_rank = {"cv_and_gemini": 0, "gemini_plus_cv_proxy": 1, "gemini_visual_primary": 2}
    sorted_evals = sorted(
        worst_by_rule.values(),
        key=lambda item: (
            sev_rank[item["severity"]],
            owner_rank.get(item["rule"].detection_owner, 1),
            item["rule"].fault_number or 99,
            -item.get("confidence_vis", 0.9),
            -item.get("sustained_frames", 0),
        ),
    )

    faults_emitted = 0
    green_emitted = 0
    for item in sorted_evals:
        rule: MetricRule = item["rule"]
        sev = item["severity"]
        if sev == "green":
            if green_emitted >= 2:
                continue
            green_emitted += 1
        else:
            if faults_emitted >= 3:
                continue
            faults_emitted += 1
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
                fault_number=rule.fault_number or None,
                detection_owner=rule.detection_owner,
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
        if rule.single_phone_blindspot or rule.planes[0] in ("side", "top"):
            caught_plane = rule.planes[0]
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
        else:
            single_caught.append(label)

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
        "tracking_quality": {
            ang: kin["tracking_quality"] for ang, kin in kin_by_angle.items()
        },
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
