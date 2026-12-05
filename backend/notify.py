from __future__ import annotations

import os
from typing import Any, Optional

import httpx

from schemas import WatchCue, clamp_watch_cue


def is_watch_alerts_enabled() -> bool:
    return bool(os.getenv("NTFY_TOPIC", "").strip())


async def send_watch_cue_ntfy(
    cue: WatchCue,
    set_number: int = 1,
    ntfy_topic: Optional[str] = None,
) -> dict[str, Any]:
    """
    Push concise coaching cue to Pixel Watch via ntfy.sh/<NTFY_TOPIC>.
    Never raises: cleanly reports 'Watch alerts off' when NTFY_TOPIC is unset,
    or logs delivery error without blocking /result.
    """
    topic = (ntfy_topic if ntfy_topic is not None else os.getenv("NTFY_TOPIC", "")).strip()
    clamped = clamp_watch_cue(cue)

    if not topic:
        return {
            "sent": False,
            "watch_alerts_enabled": False,
            "channel": "disabled",
            "headline": clamped.headline,
            "cue_text": clamped.cue_text,
            "detail": "Watch alerts off (NTFY_TOPIC unset)",
        }

    url = f"https://ntfy.sh/{topic}"
    priority_map = {"info": "default", "warning": "high", "critical": "urgent"}
    tags_map = {"info": "muscle,Checkmark", "warning": "warning,muscle", "critical": "rotating_light,warning"}

    headers = {
        "Title": f"Set {set_number} · {clamped.headline}",
        "Priority": priority_map.get(clamped.priority, "default"),
        "Tags": tags_map.get(clamped.priority, "muscle"),
    }

    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            resp = await client.post(url, content=clamped.cue_text.encode("utf-8"), headers=headers)
            resp.raise_for_status()
        return {
            "sent": True,
            "watch_alerts_enabled": True,
            "channel": "ntfy.sh",
            "topic": topic,
            "headline": clamped.headline,
            "cue_text": clamped.cue_text,
            "detail": f"Pushed to ntfy.sh/{topic}",
        }
    except Exception as exc:
        return {
            "sent": False,
            "watch_alerts_enabled": True,
            "channel": "ntfy.sh",
            "topic": topic,
            "headline": clamped.headline,
            "cue_text": clamped.cue_text,
            "detail": f"ntfy.sh push failed: {exc}",
        }
