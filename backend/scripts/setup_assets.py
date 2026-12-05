from __future__ import annotations

import json
import math
import sys
import urllib.request
from pathlib import Path
from typing import Any

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from cv_render import POSE_BONES, _FfmpegVideoPipe


POSE_TASK_URL = (
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
    "pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task"
)


def download_pose_model(dest: Path) -> bool:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 5_000_000:
        print(f"[setup_assets] Pose model already exists: {dest} ({dest.stat().st_size / 1e6:.1f} MB)")
        return True
    print(f"[setup_assets] Downloading pose_landmarker_heavy.task to {dest} ...")
    try:
        urllib.request.urlretrieve(POSE_TASK_URL, str(dest))
        print(f"[setup_assets] Downloaded ({dest.stat().st_size / 1e6:.1f} MB)")
        return True
    except Exception as exc:
        print(f"[setup_assets] Warning: could not download pose model ({exc}).")
        return False


def _make_blank_33() -> list[dict[str, float]]:
    return [
        {"x": 0.5, "y": 0.5, "z": 0.0, "v": 0.96, "wx": 0.0, "wy": 0.0, "wz": 0.0}
        for _ in range(33)
    ]


def synthesize_ohp_multiview_landmarks(
    rep_specs: list[dict[str, Any]],
    fps: int = 15,
    side_offset_sec: float = 0.40,
    top_offset_sec: float = -0.27,
) -> tuple[dict[str, list[dict[str, Any]]], float]:
    """
    Generate biomechanically realistic 3-camera (front, side, top) landmark timelines
    for a Seated Shoulder Press set starting directly from the bottom shoulder rack (Rep 1).
    Convention: t_master = t_secondary + offset_sec  =>  t_physical_at_sec_frame = t_local + offset_sec.
    """
    # Build master physical timeline events
    t_cursor = 0.45  # brief 0.45s rack setup at shoulders before Rep 1 concentric liftoff
    events: list[dict[str, Any]] = []
    for spec in rep_specs:
        conc_dur = float(spec.get("conc_sec", 0.95))
        hold_dur = float(spec.get("hold_sec", 0.15))
        ecc_dur = float(spec.get("ecc_sec", 0.95))
        pause_dur = float(spec.get("pause_sec", 0.30))
        events.append(
            {
                "t_start": t_cursor,
                "t_peak_start": t_cursor + conc_dur,
                "t_peak_end": t_cursor + conc_dur + hold_dur,
                "t_end": t_cursor + conc_dur + hold_dur + ecc_dur,
                "spec": spec,
            }
        )
        t_cursor += conc_dur + hold_dur + ecc_dur + pause_dur

    total_dur = t_cursor + 0.40

    def _eval_pose_at_physical_time(t_phys: float, angle: str) -> list[dict[str, float]]:
        pts = _make_blank_33()
        active_ev = None
        phase = 0.0  # 0 = shoulders, 1 = overhead lockout
        in_concentric = False

        for ev in events:
            if ev["t_start"] <= t_phys <= ev["t_end"]:
                active_ev = ev
                if t_phys <= ev["t_peak_start"]:
                    u = (t_phys - ev["t_start"]) / max(1e-4, ev["t_peak_start"] - ev["t_start"])
                    phase = 0.5 * (1.0 - math.cos(math.pi * u))
                    in_concentric = True
                elif t_phys <= ev["t_peak_end"]:
                    phase = 1.0
                    in_concentric = True
                else:
                    u = (t_phys - ev["t_peak_end"]) / max(1e-4, ev["t_end"] - ev["t_peak_end"])
                    phase = 0.5 * (1.0 + math.cos(math.pi * u))
                break

        spec = active_ev["spec"] if active_ev else {}
        trunk_lean_deg = float(spec.get("trunk_lean_deg", 6.0)) * (0.25 + 0.75 * phase)
        forearm_deg = float(spec.get("forearm_deg", 5.0)) * (1.0 - 0.35 * phase)
        lockout_deg = float(spec.get("lockout_deg", 170.0))
        asym_pct = float(spec.get("asym_pct", 3.0)) * phase
        flare_deg = float(spec.get("flare_deg", 45.0))
        wobble_amp = float(spec.get("wobble_amp", 0.002)) if in_concentric else 0.001
        wobble_x = wobble_amp * math.sin(2.0 * math.pi * 3.6 * t_phys)

        torso_len = 0.24
        sh_width = 0.16

        if angle == "side":
            hip_x, hip_y = 0.52, 0.68
            lean_rad = math.radians(trunk_lean_deg)
            # Leaning backward moves shoulders toward +X while hip stays anchored on seat
            sh_x = hip_x + torso_len * math.sin(lean_rad)
            sh_y = hip_y - torso_len * math.cos(lean_rad)

            # Elbow rises from slightly below shoulder to mid-overhead; wrist rises to lockout
            lock_shortfall = max(0.0, (174.0 - lockout_deg) / 180.0) * 0.05
            wr_y = (sh_y - 0.02) - (0.24 - lock_shortfall) * phase
            el_y = (sh_y + 0.09) - 0.19 * phase

            fa_len = max(0.06, el_y - wr_y)
            fa_dx = fa_len * math.tan(math.radians(forearm_deg))
            # Achieve target interior elbow angle at peak
            bend_offset = max(0.008, (180.0 - (90.0 + (lockout_deg - 90.0) * phase)) * 0.0016)
            el_x = sh_x - bend_offset
            wr_x = el_x + fa_dx

            pts[0].update(x=sh_x - 0.01, y=sh_y - 0.10)
            for idx in (11, 12):
                pts[idx].update(x=sh_x, y=sh_y)
            for idx in (13, 14):
                pts[idx].update(x=el_x, y=el_y)
            for idx in (15, 16):
                pts[idx].update(x=wr_x, y=wr_y)
            for idx in (23, 24):
                pts[idx].update(x=hip_x, y=hip_y)
            for idx in (25, 26):
                pts[idx].update(x=hip_x - 0.12, y=hip_y + 0.02)
            for idx in (27, 28):
                pts[idx].update(x=hip_x - 0.12, y=0.88)

        elif angle == "top":
            # High-45 view looking down at shoulders/arms
            hip_x, hip_y = 0.50, 0.70
            sh_lx, sh_rx = 0.50 - sh_width * 0.5, 0.50 + sh_width * 0.5
            sh_y = 0.48
            flare_rad = math.radians(flare_deg)
            ua_proj = 0.10 * (1.0 - 0.30 * phase)
            lat = ua_proj * math.sin(flare_rad)
            fwd = ua_proj * math.cos(flare_rad)

            el_lx, el_ly = sh_lx - lat + wobble_x, sh_y + fwd - 0.06 * phase
            el_rx, el_ry = sh_rx + lat + wobble_x, sh_y + fwd - 0.06 * phase

            asym_dy = (asym_pct / 100.0) * sh_width
            wr_base_y = (sh_y + 0.02) - 0.22 * phase
            wr_lx = el_lx + 0.01 + wobble_x
            wr_rx = el_rx - 0.01 + wobble_x
            wr_ly = wr_base_y - 0.5 * asym_dy
            wr_ry = wr_base_y + 0.5 * asym_dy

            pts[0].update(x=0.50, y=sh_y - 0.08)
            pts[11].update(x=sh_lx, y=sh_y, wx=-0.18, wy=-0.40, wz=0.0)
            pts[12].update(x=sh_rx, y=sh_y, wx=0.18, wy=-0.40, wz=0.0)
            pts[13].update(
                x=el_lx,
                y=el_ly,
                wx=-0.18 - 0.26 * math.sin(flare_rad),
                wy=-0.35,
                wz=-0.26 * math.cos(flare_rad),
            )
            pts[14].update(
                x=el_rx,
                y=el_ry,
                wx=0.18 + 0.26 * math.sin(flare_rad),
                wy=-0.35,
                wz=-0.26 * math.cos(flare_rad),
            )
            pts[15].update(x=wr_lx, y=wr_ly)
            pts[16].update(x=wr_rx, y=wr_ry)
            pts[23].update(x=0.45, y=hip_y)
            pts[24].update(x=0.55, y=hip_y)
            pts[25].update(x=0.44, y=0.80)
            pts[26].update(x=0.56, y=0.80)
            pts[27].update(x=0.44, y=0.90)
            pts[28].update(x=0.56, y=0.90)

        else:
            # Front view (master clock)
            sh_lx, sh_rx = 0.50 - sh_width * 0.5, 0.50 + sh_width * 0.5
            sh_y = 0.44
            hip_y = sh_y + torso_len

            asym_dy = (asym_pct / 100.0) * sh_width
            lock_shortfall = max(0.0, (174.0 - lockout_deg) / 180.0) * 0.05
            wr_base_y = (sh_y - 0.02) - (0.24 - lock_shortfall) * phase
            el_y = (sh_y + 0.09) - 0.18 * phase

            bend_out = max(0.008, (180.0 - (88.0 + (lockout_deg - 88.0) * phase)) * 0.0014)
            el_lx = sh_lx - bend_out + wobble_x
            el_rx = sh_rx + bend_out + wobble_x

            fa_len = max(0.06, el_y - wr_base_y)
            fa_dx = fa_len * math.tan(math.radians(forearm_deg))
            wr_lx = el_lx - fa_dx + wobble_x
            wr_rx = el_rx + fa_dx + wobble_x
            wr_ly = wr_base_y - 0.5 * asym_dy
            wr_ry = wr_base_y + 0.5 * asym_dy

            pts[0].update(x=0.50 + wobble_x * 0.3, y=sh_y - 0.11)
            pts[11].update(x=sh_lx, y=sh_y)
            pts[12].update(x=sh_rx, y=sh_y)
            pts[13].update(x=el_lx, y=el_y)
            pts[14].update(x=el_rx, y=el_y)
            pts[15].update(x=wr_lx, y=wr_ly)
            pts[16].update(x=wr_rx, y=wr_ry)
            pts[23].update(x=0.45, y=hip_y)
            pts[24].update(x=0.55, y=hip_y)
            pts[25].update(x=0.43, y=0.79)
            pts[26].update(x=0.57, y=0.79)
            pts[27].update(x=0.43, y=0.90)
            pts[28].update(x=0.57, y=0.90)

        return pts

    offsets = {"front": 0.0, "side": side_offset_sec, "top": top_offset_sec}
    n_frames = int(round(total_dur * fps))
    views: dict[str, list[dict[str, Any]]] = {}

    for angle, off in offsets.items():
        frames = []
        for idx in range(n_frames):
            t_local = idx / float(fps)
            # t_master = t_local + off
            t_phys = min(max(0.0, t_local + off), total_dur)
            pts = _eval_pose_at_physical_time(t_phys, angle)
            frames.append(
                {
                    "frame_idx": idx,
                    "timestamp_sec": round(t_local, 4),
                    "detected": True,
                    "landmarks": pts,
                }
            )
        views[angle] = frames

    return views, round(total_dur, 2)


def _render_synthetic_gym_video(
    out_mp4: Path,
    sidecar_json: Path,
    angle: str,
    frames_data: list[dict[str, Any]],
    fps: int = 15,
    width: int = 854,
    height: int = 480,
) -> None:
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    writer = _FfmpegVideoPipe(out_mp4, width, height, fps=float(fps))
    try:
        for f in frames_data:
            img = np.full((height, width, 3), (18, 22, 30), dtype=np.uint8)
            # Subtle gym rack & bench backdrop
            cv2.line(img, (0, int(height * 0.90)), (width, int(height * 0.90)), (38, 46, 60), 2)
            cv2.rectangle(
                img,
                (int(width * 0.22), int(height * 0.08)),
                (int(width * 0.78), int(height * 0.90)),
                (28, 35, 46),
                2,
            )
            pts = f["landmarks"]
            # Draw dumbbell/bar line between wrists
            wl = (int(pts[15]["x"] * width), int(pts[15]["y"] * height))
            wr = (int(pts[16]["x"] * width), int(pts[16]["y"] * height))
            if angle != "side":
                cv2.line(img, (wl[0] - 18, wl[1]), (wl[0] + 18, wl[1]), (160, 175, 195), 7, cv2.LINE_AA)
                cv2.line(img, (wr[0] - 18, wr[1]), (wr[0] + 18, wr[1]), (160, 175, 195), 7, cv2.LINE_AA)
            else:
                cv2.circle(img, wl, 14, (150, 165, 185), -1, cv2.LINE_AA)

            # Draw athlete silhouette
            head = (int(pts[0]["x"] * width), int(pts[0]["y"] * height))
            cv2.circle(img, head, 20, (95, 115, 140), -1, cv2.LINE_AA)
            for a_i, b_i in POSE_BONES:
                pa = (int(pts[a_i]["x"] * width), int(pts[a_i]["y"] * height))
                pb = (int(pts[b_i]["x"] * width), int(pts[b_i]["y"] * height))
                cv2.line(img, pa, pb, (110, 135, 165), 12, cv2.LINE_AA)

            cv2.putText(
                img,
                f"GOLDEN DEMO · {angle.upper()} CAM",
                (20, height - 20),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                (110, 130, 155),
                1,
                cv2.LINE_AA,
            )
            writer.write(img)
    finally:
        writer.close()

    payload = {
        "angle": angle,
        "width": width,
        "height": height,
        "fps": float(fps),
        "frame_count": len(frames_data),
        "duration_sec": round(len(frames_data) / float(fps), 3),
        "detector": "golden_ground_truth_sidecar",
        "frames": frames_data,
    }
    sidecar_json.write_text(json.dumps(payload), encoding="utf-8")


def generate_golden_sets() -> None:
    clips_root = BACKEND_DIR / "assets" / "golden_clips"
    cache_root = BACKEND_DIR / "assets" / "golden_cache"
    cache_root.mkdir(parents=True, exist_ok=True)

    # Golden Set 1: 5-rep Seated Shoulder Press with progressive backward lean, T-flare, and Rep 5 fatigue+wobble
    set1_specs = [
        {"conc_sec": 0.80, "ecc_sec": 0.90, "trunk_lean_deg": 7.0, "forearm_deg": 5.5, "lockout_deg": 170.0, "asym_pct": 3.5, "flare_deg": 48.0, "wobble_amp": 0.002},
        {"conc_sec": 0.85, "ecc_sec": 0.90, "trunk_lean_deg": 9.0, "forearm_deg": 6.5, "lockout_deg": 168.0, "asym_pct": 4.5, "flare_deg": 54.0, "wobble_amp": 0.0025},
        {"conc_sec": 0.95, "ecc_sec": 0.95, "trunk_lean_deg": 15.5, "forearm_deg": 11.5, "lockout_deg": 163.0, "asym_pct": 8.5, "flare_deg": 72.0, "wobble_amp": 0.004},
        {"conc_sec": 1.10, "ecc_sec": 1.00, "trunk_lean_deg": 22.5, "forearm_deg": 14.0, "lockout_deg": 156.0, "asym_pct": 13.8, "flare_deg": 84.0, "wobble_amp": 0.008},
        {"conc_sec": 1.42, "ecc_sec": 1.05, "trunk_lean_deg": 24.5, "forearm_deg": 19.5, "lockout_deg": 148.0, "asym_pct": 15.5, "flare_deg": 86.0, "wobble_amp": 0.026},
    ]
    views_1, _ = synthesize_ohp_multiview_landmarks(
        set1_specs, fps=15, side_offset_sec=0.40, top_offset_sec=-0.27
    )
    for ang, f_list in views_1.items():
        mp4_p = clips_root / "set_1" / f"{ang}.mp4"
        sc_p = clips_root / "set_1" / f"{ang}.landmarks.json"
        _render_synthetic_gym_video(mp4_p, sc_p, ang, f_list, fps=15)

    # Golden Set 2: 6-rep Seated Shoulder Press after applying "Ribs down" watch cue -> crisp improvement!
    set2_specs = [
        {"conc_sec": 0.82, "ecc_sec": 0.90, "trunk_lean_deg": 6.0, "forearm_deg": 4.5, "lockout_deg": 171.0, "asym_pct": 3.0, "flare_deg": 42.0, "wobble_amp": 0.002},
        {"conc_sec": 0.84, "ecc_sec": 0.90, "trunk_lean_deg": 6.8, "forearm_deg": 5.0, "lockout_deg": 170.0, "asym_pct": 3.2, "flare_deg": 44.0, "wobble_amp": 0.002},
        {"conc_sec": 0.86, "ecc_sec": 0.90, "trunk_lean_deg": 7.5, "forearm_deg": 5.5, "lockout_deg": 169.0, "asym_pct": 4.0, "flare_deg": 46.0, "wobble_amp": 0.0025},
        {"conc_sec": 0.88, "ecc_sec": 0.92, "trunk_lean_deg": 8.0, "forearm_deg": 6.2, "lockout_deg": 168.0, "asym_pct": 4.2, "flare_deg": 48.0, "wobble_amp": 0.0028},
        {"conc_sec": 0.92, "ecc_sec": 0.92, "trunk_lean_deg": 8.5, "forearm_deg": 7.0, "lockout_deg": 166.0, "asym_pct": 4.8, "flare_deg": 50.0, "wobble_amp": 0.003},
        {"conc_sec": 0.98, "ecc_sec": 0.95, "trunk_lean_deg": 9.2, "forearm_deg": 8.2, "lockout_deg": 160.0, "asym_pct": 5.4, "flare_deg": 53.0, "wobble_amp": 0.0035},
    ]
    views_2, _ = synthesize_ohp_multiview_landmarks(
        set2_specs, fps=15, side_offset_sec=0.20, top_offset_sec=-0.13
    )
    for ang, f_list in views_2.items():
        mp4_p = clips_root / "set_2" / f"{ang}.mp4"
        sc_p = clips_root / "set_2" / f"{ang}.landmarks.json"
        _render_synthetic_gym_video(mp4_p, sc_p, ang, f_list, fps=15)

    # Pre-build golden_cache JSONs by running deterministic CV truth + rich coaching copy
    from cv_engine import run_cv_pipeline
    from gemini_engine import build_cv_only_analysis

    for s_num in (1, 2):
        tmp_out = BACKEND_DIR / "assets" / "golden_cache" / f"_build_set_{s_num}"
        raw_map = {
            ang: clips_root / f"set_{s_num}" / f"{ang}.mp4"
            for ang in ("front", "side", "top")
        }
        prior = (
            json.loads((cache_root / "golden_set_1.json").read_text(encoding="utf-8"))
            if s_num == 2 and (cache_root / "golden_set_1.json").exists()
            else None
        )
        cv_res = run_cv_pipeline(
            raw_clips=raw_map,
            session_set_dir=tmp_out,
            lift_override="ohp",
            set_number=s_num,
            target_reps=6,
            prior_set_summary=prior,
            parallel_detect=False,
        )
        form = build_cv_only_analysis(
            telemetry=cv_res["telemetry"],
            set_number=s_num,
            target_reps=6,
            prior_set=prior,
        )
        if s_num == 1:
            form = form.model_copy(
                update={
                    "summary_text": (
                        "Strong opening two reps from the shoulder rack, but as fatigue built on Reps 4–5 "
                        "your lower back hyperextended >22° (SIDE view), elbows flared into an 85° T-plane (TOP view), "
                        "and Rep 5 hit a 35%+ speed drop with lateral wobble."
                    ),
                    "analysis_source": "golden_cache",
                    "model_used": "golden-cached-multimodal",
                }
            )
        else:
            form = form.model_copy(
                update={
                    "summary_text": (
                        "Huge improvement after the 'Ribs down' watch cue: lumbar lean stayed under 9.5° across all 6 reps "
                        "(SIDE view) and elbows tracked cleanly in the ~48° scapular plane (TOP view), with only mild lockout "
                        "shortness on Rep 6."
                    ),
                    "analysis_source": "golden_cache",
                    "model_used": "golden-cached-multimodal",
                }
            )
        (cache_root / f"golden_set_{s_num}.json").write_text(
            json.dumps(form.model_dump(), indent=2), encoding="utf-8"
        )
        # Clean temporary build artifacts
        import shutil
        shutil.rmtree(tmp_out, ignore_errors=True)

    print("[setup_assets] Generated golden_set_1, golden_set_2, and golden_cache JSONs.")


if __name__ == "__main__":
    model_dest = BACKEND_DIR / "assets" / "models" / "pose_landmarker_heavy.task"
    download_pose_model(model_dest)
    generate_golden_sets()
