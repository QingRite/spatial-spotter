from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, Literal, Optional
from fastapi import WebSocket

from form_rules import infer_lift_from_name


ANGLES: tuple[str, ...] = ("front", "side", "top")


@dataclass
class PhoneState:
    angle: str
    connected: bool = False
    camera_on: bool = False
    landscape: bool = False
    recording: bool = False
    upload_status: Literal["idle", "uploading", "uploaded", "error"] = "idle"
    upload_progress: int = 0
    last_seen: float = 0.0

    @property
    def ready(self) -> bool:
        return bool(self.connected and self.camera_on and self.landscape)

    def to_dict(self) -> dict[str, Any]:
        return {
            "angle": self.angle,
            "connected": self.connected,
            "camera_on": self.camera_on,
            "landscape": self.landscape,
            "ready": self.ready,
            "recording": self.recording,
            "upload_status": self.upload_status,
            "upload_progress": self.upload_progress,
            "last_seen": round(self.last_seen, 2),
        }


@dataclass
class WatchState:
    connected: bool = False
    bpm: Optional[int] = None
    last_seen: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "connected": self.connected,
            "bpm": self.bpm,
            "last_seen": round(self.last_seen, 2),
        }


@dataclass
class Room:
    code: str
    created_at: float = field(default_factory=time.time)
    athlete_name: str = ""
    lift_override: str = "auto"  # 'auto' | 'ohp' | 'bench' | 'squat'
    plan: list[dict[str, Any]] = field(default_factory=list)
    active_plan_index: int = 0
    active_plan_set: int = 1
    current_set_number: int = 1
    capture_state: Literal["idle", "countdown", "recording", "uploading", "analyzing"] = "idle"
    countdown_sec: int = 3
    countdown_started_at: float = 0.0
    recording_started_at: float = 0.0
    expected_angles: set[str] = field(default_factory=lambda: {"front", "side", "top"})

    phones: dict[str, PhoneState] = field(
        default_factory=lambda: {ang: PhoneState(angle=ang) for ang in ANGLES}
    )
    watch: WatchState = field(default_factory=WatchState)

    uploaded_clips: dict[int, dict[str, str]] = field(default_factory=dict)
    sets_results: dict[int, dict[str, Any]] = field(default_factory=dict)
    active_jobs: set[int] = field(default_factory=set)
    previous_interaction_id: Optional[str] = None

    dashboard_sockets: set[WebSocket] = field(default_factory=set)
    phone_sockets: dict[str, WebSocket] = field(default_factory=dict)
    watch_sockets: set[WebSocket] = field(default_factory=set)

    def effective_lift(self) -> str:
        if self.lift_override in ("ohp", "bench", "squat"):
            return self.lift_override
        if 0 <= self.active_plan_index < len(self.plan):
            row = self.plan[self.active_plan_index]
            inferred = row.get("inferred_lift") or infer_lift_from_name(row.get("exercise", ""))
            if inferred in ("ohp", "bench", "squat"):
                return inferred
        return "auto"

    def current_plan_target(self) -> Optional[dict[str, Any]]:
        if not self.plan or not (0 <= self.active_plan_index < len(self.plan)):
            return None
        row = self.plan[self.active_plan_index]
        return {
            "exercise_index": self.active_plan_index + 1,
            "total_exercises": len(self.plan),
            "set_in_exercise": self.active_plan_set,
            "total_sets": int(row.get("sets", 3) or 3),
            "exercise": row.get("exercise", "Seated Shoulder Press"),
            "reps": str(row.get("reps", "8")),
            "weight": str(row.get("weight", "2x8 kg")),
            "rest_sec": int(row.get("rest_sec", 90) or 90),
            "inferred_lift": row.get("inferred_lift", "ohp"),
        }

    def phones_snapshot(self) -> dict[str, dict[str, Any]]:
        return {ang: p.to_dict() for ang, p in self.phones.items()}

    def state_snapshot(self) -> dict[str, Any]:
        cur_uploads = list(self.uploaded_clips.get(self.current_set_number, {}).keys())
        return {
            "room": self.code,
            "athlete_name": self.athlete_name,
            "lift_override": self.lift_override,
            "effective_lift": self.effective_lift(),
            "plan": self.plan,
            "active_plan_index": self.active_plan_index,
            "active_plan_set": self.active_plan_set,
            "plan_target": self.current_plan_target(),
            "current_set_number": self.current_set_number,
            "capture_state": self.capture_state,
            "countdown_sec": self.countdown_sec,
            "countdown_started_at": self.countdown_started_at,
            "recording_started_at": self.recording_started_at,
            "expected_angles": sorted(self.expected_angles),
            "uploaded_angles": sorted(cur_uploads),
            "phones": self.phones_snapshot(),
            "all_phones_ready": all(p.ready for p in self.phones.values()),
            "watch": self.watch.to_dict(),
            "sets": {str(k): v for k, v in sorted(self.sets_results.items())},
        }


class RoomManager:
    def __init__(self) -> None:
        self._rooms: dict[str, Room] = {}
        self._heartbeat_task: Optional[asyncio.Task[None]] = None

    def get_or_create(self, code: str) -> Room:
        norm = (code or "RACK01").strip().upper()[:12] or "RACK01"
        if norm not in self._rooms:
            self._rooms[norm] = Room(code=norm)
        return self._rooms[norm]

    def start_heartbeat(self) -> None:
        if self._heartbeat_task is None or self._heartbeat_task.done():
            self._heartbeat_task = asyncio.create_task(self._heartbeat_loop())

    def stop_heartbeat(self) -> None:
        if self._heartbeat_task and not self._heartbeat_task.done():
            self._heartbeat_task.cancel()

    async def _safe_send(self, ws: WebSocket, payload: dict[str, Any]) -> bool:
        try:
            await ws.send_json(payload)
            return True
        except Exception:
            return False

    async def broadcast_room(
        self,
        room: Room,
        payload: dict[str, Any],
        include_phones: bool = True,
        include_watch: bool = True,
    ) -> None:
        dead_dash: list[WebSocket] = []
        for ws in list(room.dashboard_sockets):
            if not await self._safe_send(ws, payload):
                dead_dash.append(ws)
        for ws in dead_dash:
            room.dashboard_sockets.discard(ws)

        if include_phones:
            for ang, ws in list(room.phone_sockets.items()):
                if not await self._safe_send(ws, payload):
                    room.phone_sockets.pop(ang, None)
                    room.phones[ang].connected = False
                    room.phones[ang].camera_on = False

        if include_watch:
            dead_watch: list[WebSocket] = []
            for ws in list(room.watch_sockets):
                if not await self._safe_send(ws, payload):
                    dead_watch.append(ws)
            for ws in dead_watch:
                room.watch_sockets.discard(ws)
            if not room.watch_sockets:
                room.watch.connected = False

    async def broadcast_state(self, room: Room) -> None:
        await self.broadcast_room(
            room,
            {"type": "STATE", "state": room.state_snapshot()},
            include_phones=True,
            include_watch=True,
        )

    async def broadcast_phones(self, room: Room) -> None:
        await self.broadcast_room(
            room,
            {
                "type": "PHONES",
                "phones": room.phones_snapshot(),
                "all_phones_ready": all(p.ready for p in room.phones.values()),
            },
            include_phones=False,
            include_watch=False,
        )

    async def _heartbeat_loop(self) -> None:
        """15s PING heartbeat and 40s stale phone/watch drop."""
        while True:
            await asyncio.sleep(15.0)
            now = time.time()
            for room in list(self._rooms.values()):
                changed = False
                # Check stale phones (>40s since last message/PONG)
                for ang, p_state in room.phones.items():
                    if p_state.connected and p_state.last_seen > 0 and (now - p_state.last_seen) > 40.0:
                        ws = room.phone_sockets.pop(ang, None)
                        if ws:
                            try:
                                await ws.close()
                            except Exception:
                                pass
                        p_state.connected = False
                        p_state.camera_on = False
                        p_state.recording = False
                        changed = True

                if room.watch.connected and room.watch.last_seen > 0 and (now - room.watch.last_seen) > 40.0:
                    for ws in list(room.watch_sockets):
                        try:
                            await ws.close()
                        except Exception:
                            pass
                    room.watch_sockets.clear()
                    room.watch.connected = False
                    room.watch.bpm = None
                    changed = True

                await self.broadcast_room(
                    room,
                    {"type": "PING", "ts": round(now, 2)},
                    include_phones=True,
                    include_watch=True,
                )
                if changed:
                    await self.broadcast_phones(room)
                    await self.broadcast_state(room)
