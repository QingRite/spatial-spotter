from __future__ import annotations

import asyncio
import json
import os
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
load_dotenv(ROOT_DIR / ".env")
load_dotenv(BACKEND_DIR / ".env")

from cv_detect import resolve_pose_model_path
from cv_engine import run_cv_pipeline
from form_rules import FORM_RULES, infer_lift_from_name
from gemini_engine import (
    answer_spotter_question,
    get_configured_models,
    run_grounded_gemini_analysis,
)
from notify import is_watch_alerts_enabled, send_watch_cue_ntfy
from rooms import ANGLES, Room, RoomManager

SESSIONS_DIR = BACKEND_DIR / "static" / "sessions"
SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"

MAX_UPLOAD_BYTES = 32 * 1024 * 1024  # Cloud Run 32 MB limit compliance

rooms = RoomManager()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    rooms.start_heartbeat()
    yield
    rooms.stop_heartbeat()


app = FastAPI(
    title="Spatial Spotter API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static/sessions", StaticFiles(directory=str(SESSIONS_DIR)), name="sessions")


# ==============================================================================
# REQUEST PAYLOAD MODELS
# ==============================================================================
class PlanUpdateRequest(BaseModel):
    athlete_name: Optional[str] = None
    lift_override: Optional[str] = None
    plan: Optional[list[dict[str, Any]]] = None
    active_plan_index: Optional[int] = None
    active_plan_set: Optional[int] = None


class StartSetRequest(BaseModel):
    set_number: Optional[int] = None
    countdown_sec: int = 3


class AdvanceSetRequest(BaseModel):
    next_plan_index: Optional[int] = None
    next_plan_set: Optional[int] = None


class AskSpotterRequest(BaseModel):
    set_number: int = 1
    question: str


# ==============================================================================
# CONFIG & PLACEMENT METADATA
# ==============================================================================
@app.get("/api/config")
async def get_config() -> dict[str, Any]:
    primary_model, fallback_models = get_configured_models()
    pose_path = resolve_pose_model_path()
    golden_root = BACKEND_DIR / "assets" / "golden_clips"
    golden_available = [
        s
        for s in (1, 2)
        if (golden_root / f"set_{s}" / "front.mp4").exists()
    ]
    profiles_meta = {
        k: {
            "display_name": p.display_name,
            "default_equipment": p.default_equipment,
            "placement_hints": p.placement_hints,
            "dos": list(p.dos),
            "donts": list(p.donts),
        }
        for k, p in FORM_RULES.items()
    }
    return {
        "gemini_model": primary_model,
        "gemini_fallback_models": fallback_models,
        "gemini_key_configured": bool(os.getenv("GEMINI_API_KEY", "").strip()),
        "watch_alerts_enabled": is_watch_alerts_enabled(),
        "ntfy_topic_configured": is_watch_alerts_enabled(),
        "pose_model_ready": pose_path.exists(),
        "pose_model_name": "MediaPipe PoseLandmarker Heavy",
        "golden_sets_available": golden_available,
        "profiles": profiles_meta,
    }


# ==============================================================================
# SESSION STATE & CAPTURE ROUTES
# ==============================================================================
@app.get("/api/session/{room_code}")
async def get_session_state(room_code: str) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    return room.state_snapshot()


@app.post("/api/session/{room_code}/plan")
async def update_session_plan(room_code: str, req: PlanUpdateRequest) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    if req.athlete_name is not None:
        room.athlete_name = req.athlete_name.strip()[:60]
    if req.lift_override in ("auto", "ohp", "bench", "squat"):
        room.lift_override = req.lift_override
    if req.plan is not None:
        normalized_plan = []
        for idx, item in enumerate(req.plan):
            ex_name = str(item.get("exercise", "")).strip() or f"Exercise {idx + 1}"
            inferred = item.get("inferred_lift") or infer_lift_from_name(ex_name)
            normalized_plan.append(
                {
                    "id": str(item.get("id") or f"row_{idx + 1}"),
                    "exercise": ex_name,
                    "sets": max(1, int(item.get("sets", 3) or 3)),
                    "reps": str(item.get("reps", "8")).strip() or "8",
                    "weight": str(item.get("weight", "2x8 kg")).strip(),
                    "rest_sec": max(15, int(item.get("rest_sec", 90) or 90)),
                    "inferred_lift": inferred,
                }
            )
        room.plan = normalized_plan
    if req.active_plan_index is not None:
        room.active_plan_index = max(0, req.active_plan_index)
    if req.active_plan_set is not None:
        room.active_plan_set = max(1, req.active_plan_set)

    await rooms.broadcast_state(room)
    return room.state_snapshot()


@app.post("/api/session/{room_code}/start")
async def start_recording_set(room_code: str, req: Optional[StartSetRequest] = None) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    countdown_sec = req.countdown_sec if req else 3
    if req and req.set_number:
        room.current_set_number = max(1, req.set_number)
    elif room.current_set_number in room.sets_results:
        room.current_set_number = max(room.sets_results.keys()) + 1

    set_num = room.current_set_number
    now = time.time()
    room.countdown_sec = max(1, min(10, countdown_sec))
    room.countdown_started_at = now
    room.recording_started_at = now + room.countdown_sec
    room.capture_state = "recording"
    room.uploaded_clips.pop(set_num, None)

    connected_ready = {ang for ang, p in room.phones.items() if p.connected and p.camera_on}
    room.expected_angles = connected_ready if connected_ready else set(ANGLES)

    for ang, p in room.phones.items():
        if p.connected:
            p.recording = True
            p.upload_status = "idle"
            p.upload_progress = 0

    await rooms.broadcast_room(
        room,
        {
            "type": "START_COUNTDOWN",
            "set_number": set_num,
            "countdown_sec": room.countdown_sec,
            "server_now": now,
            "start_at": room.recording_started_at,
        },
        include_phones=True,
        include_watch=True,
    )
    await rooms.broadcast_phones(room)
    await rooms.broadcast_state(room)
    return {"ok": True, "set_number": set_num, "state": room.state_snapshot()}


@app.post("/api/session/{room_code}/stop")
async def stop_recording_set(room_code: str) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    now = time.time()
    set_num = room.current_set_number
    elapsed = now - room.countdown_started_at if room.countdown_started_at > 0 else 999.0

    # Early-stop rule: stopping within countdown + 1.0s cancels the set cleanly!
    if elapsed < (room.countdown_sec + 1.0):
        room.capture_state = "idle"
        room.countdown_started_at = 0.0
        room.recording_started_at = 0.0
        for p in room.phones.values():
            p.recording = False
            p.upload_status = "idle"
            p.upload_progress = 0
        reason = "Set cancelled — stopped before 1 second of active recording."
        await rooms.broadcast_room(
            room,
            {
                "type": "SET_CANCELLED",
                "set_number": set_num,
                "reason": reason,
            },
            include_phones=True,
            include_watch=True,
        )
        await rooms.broadcast_phones(room)
        await rooms.broadcast_state(room)
        return {"ok": True, "cancelled": True, "reason": reason, "state": room.state_snapshot()}

    room.capture_state = "uploading"
    for p in room.phones.values():
        if p.recording:
            p.recording = False
            p.upload_status = "uploading"
            p.upload_progress = 0

    await rooms.broadcast_room(
        room,
        {
            "type": "STOP_RECORDING",
            "set_number": set_num,
        },
        include_phones=True,
        include_watch=True,
    )
    await rooms.broadcast_phones(room)
    await rooms.broadcast_state(room)
    return {"ok": True, "cancelled": False, "set_number": set_num, "state": room.state_snapshot()}


@app.post("/api/session/{room_code}/advance")
async def advance_to_next_set(room_code: str, req: Optional[AdvanceSetRequest] = None) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    room.capture_state = "idle"
    room.current_set_number = max([room.current_set_number, *room.sets_results.keys()]) + 1

    if req and req.next_plan_index is not None and req.next_plan_set is not None:
        room.active_plan_index = req.next_plan_index
        room.active_plan_set = req.next_plan_set
    elif room.plan and 0 <= room.active_plan_index < len(room.plan):
        cur_row = room.plan[room.active_plan_index]
        total_sets = int(cur_row.get("sets", 3) or 3)
        if room.active_plan_set < total_sets:
            room.active_plan_set += 1
        elif room.active_plan_index + 1 < len(room.plan):
            room.active_plan_index += 1
            room.active_plan_set = 1

    for p in room.phones.values():
        p.recording = False
        p.upload_status = "idle"
        p.upload_progress = 0

    await rooms.broadcast_phones(room)
    await rooms.broadcast_state(room)
    return room.state_snapshot()


@app.post("/api/session/{room_code}/clear")
async def clear_session(room_code: str) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    room.capture_state = "idle"
    room.current_set_number = 1
    room.active_plan_index = 0
    room.active_plan_set = 1
    room.uploaded_clips.clear()
    room.sets_results.clear()
    room.active_jobs.clear()
    room.previous_interaction_id = None

    for p in room.phones.values():
        p.recording = False
        p.upload_status = "idle"
        p.upload_progress = 0

    room_dir = SESSIONS_DIR / room.code
    if room_dir.exists():
        shutil.rmtree(room_dir, ignore_errors=True)

    await rooms.broadcast_phones(room)
    await rooms.broadcast_state(room)
    return {"ok": True, "state": room.state_snapshot()}


# ==============================================================================
# VIDEO UPLOAD & PIPELINE EXECUTION
# ==============================================================================
@app.post("/api/upload/{room_code}/{angle}")
async def upload_camera_clip(
    room_code: str,
    angle: str,
    set_number: int = Query(default=1, ge=1),
    file: UploadFile = File(...),
) -> dict[str, Any]:
    angle_norm = angle.strip().lower()
    if angle_norm not in ANGLES:
        raise HTTPException(status_code=400, detail=f"Invalid camera angle '{angle}'.")

    room = rooms.get_or_create(room_code)
    set_dir = SESSIONS_DIR / room.code / f"set_{set_number}"
    set_dir.mkdir(parents=True, exist_ok=True)

    ext = Path(file.filename or "clip.webm").suffix.lower()
    if ext not in (".webm", ".mp4", ".mov", ".mkv"):
        ext = ".webm"
    raw_dest = set_dir / f"raw_{angle_norm}{ext}"

    written = 0
    with raw_dest.open("wb") as out_f:
        while True:
            chunk = await file.read(512 * 1024)
            if not chunk:
                break
            written += len(chunk)
            if written > MAX_UPLOAD_BYTES:
                out_f.close()
                raw_dest.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail="Clip exceeds 32 MB Cloud Run limit.")
            out_f.write(chunk)

    room.uploaded_clips.setdefault(set_number, {})[angle_norm] = str(raw_dest)
    p_state = room.phones[angle_norm]
    p_state.recording = False
    p_state.upload_status = "uploaded"
    p_state.upload_progress = 100
    p_state.last_seen = time.time()

    uploaded_angles = set(room.uploaded_clips[set_number].keys())
    await rooms.broadcast_room(
        room,
        {
            "type": "UPLOAD_DONE",
            "set_number": set_number,
            "angle": angle_norm,
            "uploaded_angles": sorted(uploaded_angles),
            "expected_angles": sorted(room.expected_angles),
        },
        include_phones=False,
        include_watch=False,
    )
    await rooms.broadcast_phones(room)
    await rooms.broadcast_state(room)

    # Auto-trigger pipeline once all expected angles have uploaded!
    if room.expected_angles.issubset(uploaded_angles) and set_number not in room.active_jobs:
        room.active_jobs.add(set_number)
        asyncio.create_task(_execute_analysis_job(room, set_number=set_number))

    return {
        "ok": True,
        "angle": angle_norm,
        "set_number": set_number,
        "bytes": written,
        "uploaded_angles": sorted(uploaded_angles),
    }


@app.post("/api/session/{room_code}/analyze")
async def trigger_manual_analyze(
    room_code: str,
    set_number: Optional[int] = Query(default=None),
) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    target_set = set_number or room.current_set_number
    clips = room.uploaded_clips.get(target_set, {})
    if not clips:
        raise HTTPException(status_code=400, detail=f"No uploaded clips found for set {target_set}.")
    if target_set not in room.active_jobs:
        room.active_jobs.add(target_set)
        asyncio.create_task(_execute_analysis_job(room, set_number=target_set))
    return {"ok": True, "set_number": target_set}


@app.post("/api/demo/load")
async def load_golden_demo(
    room: str = Query(default="RACK01"),
    set: int = Query(default=1, ge=1, le=2),
) -> dict[str, Any]:
    room_obj = rooms.get_or_create(room)
    golden_dir = BACKEND_DIR / "assets" / "golden_clips" / f"set_{set}"
    if not (golden_dir / "front.mp4").exists():
        raise HTTPException(
            status_code=404,
            detail=f"Golden set {set} clips not found in backend/assets/golden_clips/set_{set}/.",
        )

    # Assign set slot cleanly: Set 1 -> 1, Set 2 -> 2 (or next set)
    set_num = set if set not in room_obj.active_jobs else max([1, *room_obj.sets_results.keys()]) + 1
    room_obj.current_set_number = set_num

    # Populate default Shoulder Press workout plan if empty so /result & /summary show rich plan context
    if not room_obj.plan:
        room_obj.plan = [
            {
                "id": "golden_ohp",
                "exercise": "Seated Dumbbell Shoulder Press",
                "sets": 2,
                "reps": "6",
                "weight": "2x8 kg",
                "rest_sec": 90,
                "inferred_lift": "ohp",
            }
        ]
        room_obj.active_plan_index = 0
        room_obj.active_plan_set = min(2, set)

    dest_dir = SESSIONS_DIR / room_obj.code / f"set_{set_num}"
    dest_dir.mkdir(parents=True, exist_ok=True)
    clip_map: dict[str, str] = {}
    for ang in ANGLES:
        src_mp4 = golden_dir / f"{ang}.mp4"
        src_sc = golden_dir / f"{ang}.landmarks.json"
        if src_mp4.exists():
            dst_mp4 = dest_dir / f"raw_{ang}.mp4"
            shutil.copy2(src_mp4, dst_mp4)
            clip_map[ang] = str(dst_mp4)
            if src_sc.exists():
                shutil.copy2(src_sc, dest_dir / f"raw_{ang}.landmarks.json")

    room_obj.uploaded_clips[set_num] = clip_map
    asyncio.create_task(
        _execute_analysis_job(
            room_obj,
            set_number=set_num,
            is_golden=True,
            golden_id=set,
        )
    )
    return {"ok": True, "room": room_obj.code, "set_number": set_num, "golden_id": set}


@app.post("/api/session/{room_code}/ask")
async def ask_spotter_endpoint(room_code: str, req: AskSpotterRequest) -> dict[str, Any]:
    room = rooms.get_or_create(room_code)
    set_entry = room.sets_results.get(req.set_number)
    if not set_entry or not set_entry.get("analysis"):
        raise HTTPException(status_code=404, detail=f"Set {req.set_number} analysis not ready.")
    ans = await answer_spotter_question(
        question=req.question,
        analysis=set_entry["analysis"],
        telemetry=set_entry.get("telemetry", {}),
    )
    return ans


async def _execute_analysis_job(
    room: Room,
    set_number: int,
    is_golden: bool = False,
    golden_id: Optional[int] = None,
) -> None:
    room.active_jobs.add(set_number)
    room.capture_state = "analyzing"
    progress_steps: list[dict[str, Any]] = []

    set_entry: dict[str, Any] = {
        "set_number": set_number,
        "is_golden": is_golden,
        "golden_id": golden_id,
        "status": "analyzing",
        "progress_steps": progress_steps,
        "video_urls": {},
        "grid_url": None,
        "cv_full_url": None,
        "telemetry": None,
        "analysis": None,
        "created_at": time.time(),
    }
    room.sets_results[set_number] = set_entry

    loop = asyncio.get_running_loop()

    async def _push_step(step_text: str) -> None:
        item = {"step": step_text, "ts": round(time.time(), 2)}
        progress_steps.append(item)
        await rooms.broadcast_room(
            room,
            {
                "type": "JOB_PROGRESS",
                "set_number": set_number,
                "step": step_text,
                "progress_steps": progress_steps,
            },
            include_phones=False,
            include_watch=False,
        )

    def _threadsafe_cb(msg: str) -> None:
        asyncio.run_coroutine_threadsafe(_push_step(msg), loop)

    await rooms.broadcast_room(
        room,
        {
            "type": "JOB_STARTED",
            "set_number": set_number,
            "is_golden": is_golden,
            "golden_id": golden_id,
        },
        include_phones=False,
        include_watch=True,
    )
    await rooms.broadcast_state(room)

    try:
        raw_map_str = room.uploaded_clips.get(set_number, {})
        raw_clips = {ang: Path(p) for ang, p in raw_map_str.items() if Path(p).exists()}
        set_dir = SESSIONS_DIR / room.code / f"set_{set_number}"

        plan_target = room.current_plan_target()
        target_reps: Optional[int] = None
        if plan_target and str(plan_target.get("reps", "")).strip().isdigit():
            target_reps = int(str(plan_target["reps"]).strip())

        prior_entry = room.sets_results.get(set_number - 1)
        prior_analysis = prior_entry.get("analysis") if prior_entry else None

        # Run CPU-intensive CV pipeline in worker thread so FastAPI event loop stays responsive
        cv_result = await asyncio.to_thread(
            run_cv_pipeline,
            raw_clips=raw_clips,
            session_set_dir=set_dir,
            lift_override=room.effective_lift(),
            set_number=set_number,
            target_reps=target_reps,
            prior_set_summary=prior_analysis,
            parallel_detect=not is_golden,
            progress_cb=_threadsafe_cb,
        )

        cache_bust = int(time.time())
        base_url = f"/static/sessions/{room.code}/set_{set_number}"
        video_urls = {
            ang: f"{base_url}/{ang}_annotated.mp4?v={cache_bust}"
            for ang in cv_result["annotated_videos"].keys()
        }
        grid_url = f"{base_url}/grid_2x2.mp4?v={cache_bust}"
        cv_full_url = f"{base_url}/cv_full.json?v={cache_bust}"

        set_entry["video_urls"] = video_urls
        set_entry["grid_url"] = grid_url
        set_entry["cv_full_url"] = cv_full_url
        set_entry["telemetry"] = cv_result["telemetry"]

        # Stream immediate CV videos & rep count to /result before Gemini finishes!
        await rooms.broadcast_room(
            room,
            {
                "type": "CV_READY",
                "set_number": set_number,
                "video_urls": video_urls,
                "cv_full_url": cv_full_url,
                "telemetry": cv_result["telemetry"],
            },
            include_phones=False,
            include_watch=False,
        )

        # Stage 4: Grounded Multimodal Gemini Analysis (with 4-tier resilience)
        form_analysis, new_ix_id = await run_grounded_gemini_analysis(
            grid_video_path=Path(cv_result["grid_video"]),
            telemetry=cv_result["telemetry"],
            set_number=set_number,
            plan_target=plan_target,
            prior_set=prior_analysis,
            previous_interaction_id=room.previous_interaction_id,
            golden_set_id=golden_id,
            progress_cb=_threadsafe_cb,
        )
        if new_ix_id:
            room.previous_interaction_id = new_ix_id

        # Stage 5: Pixel Watch Cue Dispatch (Wear OS WS if connected + ntfy.sh push)
        await _push_step("Dispatching next-set watch cue to Pixel Watch...")
        ntfy_status = await send_watch_cue_ntfy(
            cue=form_analysis.next_set_watch_cue,
            set_number=set_number,
        )
        if room.watch.connected and room.watch_sockets:
            await rooms.broadcast_room(
                room,
                {
                    "type": "WATCH_CUE",
                    "set_number": set_number,
                    "cue": form_analysis.next_set_watch_cue.model_dump(),
                    "rep_count": form_analysis.rep_count,
                },
                include_phones=False,
                include_watch=True,
            )
            ntfy_status["wear_os_ws_pushed"] = True

        final_analysis = form_analysis.model_copy(update={"watch_delivery": ntfy_status})
        analysis_dict = final_analysis.model_dump()
        (set_dir / "analysis.json").write_text(
            json.dumps(analysis_dict, indent=2), encoding="utf-8"
        )

        set_entry["status"] = "complete"
        set_entry["analysis"] = analysis_dict
        room.capture_state = "idle"
        await _push_step("Set analysis complete.")

        await rooms.broadcast_room(
            room,
            {
                "type": "JOB_COMPLETE",
                "set_number": set_number,
                "set_result": set_entry,
            },
            include_phones=False,
            include_watch=True,
        )
        await rooms.broadcast_state(room)
    except Exception as exc:
        room.capture_state = "idle"
        set_entry["status"] = "error"
        set_entry["error"] = str(exc)
        await rooms.broadcast_room(
            room,
            {
                "type": "JOB_ERROR",
                "set_number": set_number,
                "error": f"Analysis failed: {exc}",
            },
            include_phones=False,
            include_watch=False,
        )
        await rooms.broadcast_state(room)
    finally:
        room.active_jobs.discard(set_number)


# ==============================================================================
# WEBSOCKET HUB: /ws/{room_code}/{role}
# Roles: dashboard | front | side | top | watch
# ==============================================================================
@app.websocket("/ws/{room_code}/{role}")
async def websocket_hub(websocket: WebSocket, room_code: str, role: str) -> None:
    role_norm = role.strip().lower()
    if role_norm not in ("dashboard", "front", "side", "top", "watch"):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    room = rooms.get_or_create(room_code)
    now = time.time()

    if role_norm == "dashboard":
        room.dashboard_sockets.add(websocket)
        await websocket.send_json({"type": "STATE", "state": room.state_snapshot()})
    elif role_norm in ANGLES:
        prev_ws = room.phone_sockets.get(role_norm)
        if prev_ws and prev_ws is not websocket:
            try:
                await prev_ws.close()
            except Exception:
                pass
        room.phone_sockets[role_norm] = websocket
        p = room.phones[role_norm]
        p.connected = True
        p.last_seen = now
        await websocket.send_json({"type": "STATE", "state": room.state_snapshot()})
        await rooms.broadcast_phones(room)
        await rooms.broadcast_state(room)
    elif role_norm == "watch":
        room.watch_sockets.add(websocket)
        room.watch.connected = True
        room.watch.last_seen = now
        await websocket.send_json({"type": "STATE", "state": room.state_snapshot()})
        await rooms.broadcast_state(room)

    try:
        while True:
            msg = await websocket.receive_json()
            msg_type = str(msg.get("type", "")).upper()
            ts_now = time.time()

            if role_norm in ANGLES:
                p = room.phones[role_norm]
                p.last_seen = ts_now
                if msg_type == "PONG":
                    continue
                if msg_type == "STATUS":
                    if "camera_on" in msg:
                        p.camera_on = bool(msg["camera_on"])
                    if "landscape" in msg:
                        p.landscape = bool(msg["landscape"])
                    if "recording" in msg:
                        p.recording = bool(msg["recording"])
                    if "upload_status" in msg and msg["upload_status"] in (
                        "idle",
                        "uploading",
                        "uploaded",
                        "error",
                    ):
                        p.upload_status = msg["upload_status"]
                    if "upload_progress" in msg:
                        p.upload_progress = int(msg["upload_progress"])
                    await rooms.broadcast_phones(room)
                    await rooms.broadcast_state(room)

            elif role_norm == "watch":
                room.watch.last_seen = ts_now
                if msg_type == "PONG":
                    continue
                if msg_type in ("WATCH_HR", "STATUS") and "bpm" in msg:
                    bpm_val = int(msg["bpm"]) if msg["bpm"] is not None else None
                    room.watch.bpm = bpm_val
                    await rooms.broadcast_room(
                        room,
                        {"type": "WATCH_HR", "bpm": bpm_val},
                        include_phones=False,
                        include_watch=False,
                    )

            elif role_norm == "dashboard":
                if msg_type == "PONG":
                    continue
                if msg_type == "REQUEST_STATE":
                    await websocket.send_json({"type": "STATE", "state": room.state_snapshot()})

    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        if role_norm == "dashboard":
            room.dashboard_sockets.discard(websocket)
        elif role_norm in ANGLES:
            if room.phone_sockets.get(role_norm) is websocket:
                room.phone_sockets.pop(role_norm, None)
                p = room.phones[role_norm]
                p.connected = False
                p.camera_on = False
                p.recording = False
                await rooms.broadcast_phones(room)
                await rooms.broadcast_state(room)
        elif role_norm == "watch":
            room.watch_sockets.discard(websocket)
            if not room.watch_sockets:
                room.watch.connected = False
                room.watch.bpm = None
                await rooms.broadcast_state(room)


# ==============================================================================
# PRODUCTION SPA STATIC SERVING (Cloud Run single-container deployment)
# ==============================================================================
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="frontend_assets")


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str):
    if full_path.startswith(("api/", "ws/", "static/")):
        raise HTTPException(status_code=404, detail="Not Found")
    if FRONTEND_DIST.exists():
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        index_html = FRONTEND_DIST / "index.html"
        if index_html.is_file():
            return FileResponse(str(index_html))
    return {
        "service": "Spatial Spotter Backend",
        "status": "online",
        "hint": "Run Vite dev server in frontend/ or build frontend/dist for single-port SPA.",
    }
