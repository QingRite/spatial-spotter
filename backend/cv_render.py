from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any, Callable, Optional

import cv2
import numpy as np

from cv_detect import resolve_ffmpeg_exe


POSE_BONES: tuple[tuple[int, int], ...] = (
    (11, 12),
    (11, 13),
    (13, 15),
    (12, 14),
    (14, 16),
    (11, 23),
    (12, 24),
    (23, 24),
    (23, 25),
    (25, 27),
    (24, 26),
    (26, 28),
)


class _FfmpegVideoPipe:
    """Pipes raw BGR24 frames into ffmpeg libx264 yuv420p +faststart for universal HTML5 playback."""

    def __init__(self, out_path: Path, width: int, height: int, fps: float):
        self.out_path = out_path
        self.width = width - (width % 2)
        self.height = height - (height % 2)
        self.fps = fps
        out_path.parent.mkdir(parents=True, exist_ok=True)
        ffmpeg_exe = resolve_ffmpeg_exe()
        cmd = [
            ffmpeg_exe,
            "-y",
            "-f",
            "rawvideo",
            "-vcodec",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-s",
            f"{self.width}x{self.height}",
            "-r",
            str(fps),
            "-i",
            "-",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-an",
            str(out_path),
        ]
        self._proc = subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE
        )

    def write(self, bgr: np.ndarray) -> None:
        if bgr.shape[1] != self.width or bgr.shape[0] != self.height:
            bgr = cv2.resize(bgr, (self.width, self.height), interpolation=cv2.INTER_AREA)
        if self._proc.stdin:
            self._proc.stdin.write(bgr.tobytes())

    def close(self) -> None:
        if self._proc.stdin:
            self._proc.stdin.close()
        stderr = self._proc.stderr.read().decode("utf-8", errors="ignore") if self._proc.stderr else ""
        rc = self._proc.wait()
        if rc != 0:
            raise RuntimeError(f"ffmpeg encode failed ({self.out_path.name}): {stderr[-400:]}")


def _load_all_frames(video_path: Path) -> list[np.ndarray]:
    cap = cv2.VideoCapture(str(video_path))
    frames: list[np.ndarray] = []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        frames.append(frame)
    cap.release()
    return frames


def _draw_skeleton_and_hud(
    frame: np.ndarray,
    coords_frame: np.ndarray,
    vis_frame: np.ndarray,
    angle: str,
    t_master: float,
    offset_sec: float,
    active_rep: Optional[dict[str, Any]],
    active_faults: list[dict[str, Any]],
    metric_snapshot: dict[str, float],
) -> np.ndarray:
    canvas = frame.copy()
    h, w = canvas.shape[:2]

    has_red = any(f["severity"] == "red" for f in active_faults)
    has_amber = any(f["severity"] == "amber" for f in active_faults)
    # BGR colors: Lime (#B8FF00 -> (0, 255, 184)), Amber (#F59E0B -> (11, 158, 245)), Red (#EF4444 -> (68, 68, 239))
    bone_color = (68, 68, 239) if has_red else ((11, 158, 245) if has_amber else (0, 255, 184))

    def _joint_visible(idx: int) -> bool:
        if float(vis_frame[idx]) < 0.25:
            return False
        x_n, y_n = float(coords_frame[idx, 0]), float(coords_frame[idx, 1])
        return 0.01 <= x_n <= 0.99 and 0.01 <= y_n <= 0.99

    # Draw bones only when both endpoints are genuinely visible (eliminates stray lines to (0, 0))
    for i_a, i_b in POSE_BONES:
        if not (_joint_visible(i_a) and _joint_visible(i_b)):
            continue
        pt_a = (int(round(coords_frame[i_a, 0] * w)), int(round(coords_frame[i_a, 1] * h)))
        pt_b = (int(round(coords_frame[i_b, 0] * w)), int(round(coords_frame[i_b, 1] * h)))
        cv2.line(canvas, pt_a, pt_b, (15, 20, 28), 6, cv2.LINE_AA)
        cv2.line(canvas, pt_a, pt_b, bone_color, 3, cv2.LINE_AA)

    # Draw visible joints
    for idx in (0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28):
        if not _joint_visible(idx):
            continue
        pt = (int(round(coords_frame[idx, 0] * w)), int(round(coords_frame[idx, 1] * h)))
        cv2.circle(canvas, pt, 6, (15, 20, 28), -1, cv2.LINE_AA)
        cv2.circle(canvas, pt, 4, (255, 255, 255) if idx in (15, 16) else bone_color, -1, cv2.LINE_AA)

    # Top translucent HUD bar
    overlay = canvas.copy()
    cv2.rectangle(overlay, (0, 0), (w, 40), (12, 15, 20), -1)
    canvas = cv2.addWeighted(overlay, 0.78, canvas, 0.22, 0)

    role_label = f"{angle.upper()} · MASTER" if angle == "front" else f"{angle.upper()} · SYNC {offset_sec:+.2f}s"
    cv2.putText(
        canvas,
        role_label,
        (12, 26),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (0, 255, 184),
        2,
        cv2.LINE_AA,
    )

    rep_txt = f"REP {active_rep['rep_number']}" if active_rep else "READY"
    time_txt = f"{rep_txt}  |  t={t_master:04.1f}s"
    cv2.putText(
        canvas,
        time_txt,
        (max(12, w - 210), 26),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (240, 245, 250),
        2,
        cv2.LINE_AA,
    )

    # Angle-specific live biomechanical readout pill bottom-left
    if angle == "side":
        readout = f"Trunk Lean {metric_snapshot.get('trunk_lean_deg', 0.0):.1f} deg  |  Elbow {metric_snapshot.get('elbow_lockout_deg', 0.0):.0f} deg"
    elif angle == "top":
        readout = f"Scap Flare {metric_snapshot.get('scapular_plane_flare_deg', 0.0):.0f} deg  |  Tilt {metric_snapshot.get('weight_tilt_deg', 0.0):.1f} deg"
    else:
        readout = f"Stack {metric_snapshot.get('forearm_vertical_deg', 0.0):.1f} deg  |  Asym {metric_snapshot.get('lr_top_asymmetry_pct', 0.0):.1f}%"

    cv2.rectangle(canvas, (10, h - 38), (min(w - 10, 355), h - 10), (14, 18, 25), -1)
    cv2.putText(
        canvas,
        readout,
        (18, h - 19),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.46,
        (210, 225, 240),
        1,
        cv2.LINE_AA,
    )

    # Fault alert banner if near a flagged fault timestamp
    if active_faults:
        top_f = active_faults[0]
        badge_col = (68, 68, 239) if top_f["severity"] == "red" else (11, 158, 245)
        label = f"! {top_f['title']} ({top_f.get('measured_value', '')})"
        cv2.rectangle(canvas, (10, 48), (min(w - 10, 410), 78), badge_col, -1)
        cv2.putText(
            canvas,
            label[:44],
            (18, 68),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.48,
            (255, 255, 255),
            2,
            cv2.LINE_AA,
        )

    return canvas


def _render_telemetry_quadrant(
    width: int,
    height: int,
    t_master: float,
    telemetry: dict[str, Any],
    active_rep: Optional[dict[str, Any]],
    snap_metrics: dict[str, float],
) -> np.ndarray:
    panel = np.full((height, width, 3), (14, 18, 24), dtype=np.uint8)
    cv2.rectangle(panel, (0, 0), (width - 1, height - 1), (42, 52, 70), 2)

    cv2.putText(
        panel,
        f"SPATIAL SPOTTER TELEMETRY   t={t_master:04.1f}s",
        (20, 36),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.65,
        (0, 255, 184),
        2,
        cv2.LINE_AA,
    )
    lift_txt = f"Lift: {telemetry.get('display_name', 'Shoulder Press')}   |   Total Reps: {telemetry.get('rep_count', 0)}"
    cv2.putText(
        panel,
        lift_txt[:58],
        (20, 68),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.50,
        (210, 220, 235),
        1,
        cv2.LINE_AA,
    )

    lines = [
        f"Current Phase : {'REP ' + str(active_rep['rep_number']) if active_rep else 'Set Transition / Rack'}",
        f"Trunk Lean    : {snap_metrics.get('trunk_lean_deg', 0.0):5.1f} deg",
        f"Forearm Stack : {snap_metrics.get('forearm_vertical_deg', 0.0):5.1f} deg",
        f"Elbow Lockout : {snap_metrics.get('elbow_lockout_deg', 0.0):5.1f} deg",
        f"L/R Asymmetry : {snap_metrics.get('lr_top_asymmetry_pct', 0.0):5.1f} %",
        f"Scapular Flare: {snap_metrics.get('scapular_plane_flare_deg', 0.0):5.1f} deg",
    ]
    if active_rep:
        lines.append(
            f"Vel Loss / Wob: {active_rep.get('velocity_loss_pct', 0.0):.1f}% / {active_rep.get('wobble_spike_pct', 0.0):.1f}%"
        )

    y = 108
    for ln in lines:
        cv2.putText(
            panel,
            ln,
            (22, y),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.52,
            (235, 242, 250),
            1,
            cv2.LINE_AA,
        )
        y += 30

    return panel


def render_multiview_outputs(
    detections: dict[str, dict[str, Any]],
    analysis_bundle: dict[str, Any],
    output_dir: Path,
    progress_cb: Optional[Callable[[str], None]] = None,
) -> dict[str, str]:
    """
    Step 3 (render):
    - Encode time-aligned annotated MP4 per camera (front_annotated.mp4, side_annotated.mp4, top_annotated.mp4)
      locked onto the front master clock so HTML5 <video> tags scrub in 1:1 sync.
    - Encode 1280x720 @ 3 fps timestamped 2x2 grid MP4 (grid_2x2.mp4) for Gemini multimodal grounding.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    telemetry = analysis_bundle["telemetry"]
    kin_by_angle = analysis_bundle["kinematics_by_angle"]
    aligned_metrics = analysis_bundle["aligned_metrics"]
    sync_info = analysis_bundle["sync"]

    master_angle = "front" if "front" in detections else next(iter(detections))
    fps = float(detections[master_angle]["fps"])
    n_master = int(detections[master_angle]["frame_count"])

    if progress_cb:
        progress_cb("Rendering synchronized skeleton-annotated MP4 streams & 3 fps 2x2 Gemini grid...")

    raw_frames_by_angle: dict[str, list[np.ndarray]] = {
        ang: _load_all_frames(Path(det["video_path"])) for ang, det in detections.items()
    }

    reps = telemetry.get("reps", [])
    faults = [
        f for f in telemetry.get("findings", []) if f.get("severity") in ("red", "amber")
    ]

    annotated_paths: dict[str, str] = {}
    writers: dict[str, _FfmpegVideoPipe] = {}
    for ang, frames in raw_frames_by_angle.items():
        if not frames:
            continue
        h0, w0 = frames[0].shape[:2]
        out_p = output_dir / f"{ang}_annotated.mp4"
        writers[ang] = _FfmpegVideoPipe(out_p, w0, h0, fps=fps)
        annotated_paths[ang] = str(out_p)

    grid_path = output_dir / "grid_2x2.mp4"
    grid_writer = _FfmpegVideoPipe(grid_path, 1280, 720, fps=3.0)
    grid_stride = max(1, int(round(fps / 3.0)))  # every 5th frame at 15 fps -> 3 fps

    try:
        for m_idx in range(n_master):
            t_m = m_idx / fps
            active_rep = next(
                (r for r in reps if r["start_sec"] - 0.1 <= t_m <= r["end_sec"] + 0.1),
                None,
            )

            rendered_views: dict[str, np.ndarray] = {}
            merged_snap: dict[str, float] = {}

            for ang, writer in writers.items():
                frames = raw_frames_by_angle[ang]
                offset_sec = float(sync_info[ang]["offset_sec"])
                ang_fps = float(detections[ang]["fps"])
                s_idx = int(np.clip(round((t_m - offset_sec) * ang_fps), 0, len(frames) - 1))

                f_idx_clamped = min(s_idx, kin_by_angle[ang]["frame_count"] - 1)
                coords_s = kin_by_angle[ang]["coords"][:, f_idx_clamped, :]
                vis_s = kin_by_angle[ang]["vis"][:, f_idx_clamped]
                snap = {
                    k: float(arr[m_idx]) for k, arr in aligned_metrics[ang].items()
                }
                for k, v in snap.items():
                    if k not in merged_snap or ang in ("side", "top"):
                        merged_snap[k] = v

                ang_faults = [
                    f
                    for f in faults
                    if ang in f.get("planes_involved", [])
                    and abs(float(f["timestamp_sec"]) - t_m) <= 0.65
                ]

                ann_bgr = _draw_skeleton_and_hud(
                    frames[s_idx],
                    coords_s,
                    vis_s,
                    ang,
                    t_m,
                    offset_sec,
                    active_rep,
                    ang_faults,
                    snap,
                )
                writer.write(ann_bgr)
                rendered_views[ang] = ann_bgr

            if m_idx % grid_stride == 0:
                quad_w, quad_h = 640, 360

                def _quad_or_placeholder(target_ang: str) -> np.ndarray:
                    if target_ang in rendered_views:
                        src = rendered_views[target_ang]
                        sh, sw = src.shape[:2]
                        scale = min(quad_w / max(1, sw), quad_h / max(1, sh))
                        nw = max(2, int(round(sw * scale)))
                        nh = max(2, int(round(sh * scale)))
                        resized = cv2.resize(src, (nw, nh), interpolation=cv2.INTER_AREA)
                        canvas_q = np.full((quad_h, quad_w, 3), (10, 12, 16), dtype=np.uint8)
                        x0 = (quad_w - nw) // 2
                        y0 = (quad_h - nh) // 2
                        canvas_q[y0 : y0 + nh, x0 : x0 + nw] = resized
                        return canvas_q
                    ph = np.full((quad_h, quad_w, 3), (12, 15, 20), dtype=np.uint8)
                    cv2.putText(
                        ph,
                        f"{target_ang.upper()} CAMERA NOT CONNECTED",
                        (140, 185),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.65,
                        (95, 110, 130),
                        2,
                        cv2.LINE_AA,
                    )
                    return ph

                q_tl = _quad_or_placeholder("front")
                q_tr = _quad_or_placeholder("side")
                q_bl = _quad_or_placeholder("top")
                q_br = _render_telemetry_quadrant(
                    quad_w, quad_h, t_m, telemetry, active_rep, merged_snap
                )

                top_row = np.hstack([q_tl, q_tr])
                bot_row = np.hstack([q_bl, q_br])
                grid_frame = np.vstack([top_row, bot_row])
                grid_writer.write(grid_frame)
    finally:
        for w_pipe in writers.values():
            w_pipe.close()
        grid_writer.close()

    return {
        "annotated_videos": annotated_paths,
        "grid_video": str(grid_path),
    }
