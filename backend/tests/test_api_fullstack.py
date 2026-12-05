from __future__ import annotations

import sys
import time
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app


def test_config_and_workout_plan_endpoints():
    with TestClient(app) as client:
        cfg = client.get("/api/config").json()
        assert cfg["pose_model_ready"] is True
        assert 1 in cfg["golden_sets_available"]
        assert "ohp" in cfg["profiles"]

        plan_resp = client.post(
            "/api/session/GYM99/plan",
            json={
                "athlete_name": "Alex",
                "plan": [
                    {
                        "exercise": "Seated Dumbbell Shoulder Press",
                        "sets": 3,
                        "reps": "8",
                        "weight": "2x8 kg",
                        "rest_sec": 90,
                    }
                ],
            },
        )
        assert plan_resp.status_code == 200
        state = plan_resp.json()
        assert state["athlete_name"] == "Alex"
        assert state["effective_lift"] == "ohp"
        assert state["plan_target"]["exercise"] == "Seated Dumbbell Shoulder Press"


def test_websocket_3phone_pairing_and_early_cancel():
    with TestClient(app) as client:
        client.post("/api/session/SYNC01/clear")
        with (
            client.websocket_connect("/ws/SYNC01/dashboard") as ws_dash,
            client.websocket_connect("/ws/SYNC01/front") as ws_f,
            client.websocket_connect("/ws/SYNC01/side") as ws_s,
            client.websocket_connect("/ws/SYNC01/top") as ws_t,
        ):
            # Drain initial STATE messages
            assert ws_dash.receive_json()["type"] == "STATE"
            assert ws_f.receive_json()["type"] == "STATE"
            assert ws_s.receive_json()["type"] == "STATE"
            assert ws_t.receive_json()["type"] == "STATE"

            # All 3 phones enable camera and rotate to landscape
            for ws_p in (ws_f, ws_s, ws_t):
                ws_p.send_json({"type": "STATUS", "camera_on": True, "landscape": True})

            snap = client.get("/api/session/SYNC01").json()
            assert snap["all_phones_ready"] is True

            # Start countdown -> stop immediately (< countdown + 1s) -> must cancel!
            start_r = client.post("/api/session/SYNC01/start", json={"countdown_sec": 3}).json()
            assert start_r["ok"] is True

            stop_r = client.post("/api/session/SYNC01/stop").json()
            assert stop_r["cancelled"] is True
            assert stop_r["state"]["capture_state"] == "idle"


def test_golden_demo_and_spotter_qa_flow():
    with TestClient(app) as client:
        client.post("/api/session/GOLD01/clear")
        load_r = client.post("/api/demo/load?room=GOLD01&set=1")
        assert load_r.status_code == 200

        # Poll until background job finishes
        deadline = time.time() + 45.0
        final_state = None
        while time.time() < deadline:
            st = client.get("/api/session/GOLD01").json()
            set_1 = st.get("sets", {}).get("1")
            if set_1 and set_1.get("status") == "complete":
                final_state = st
                break
            time.sleep(0.5)

        assert final_state is not None, "Golden Set 1 job did not complete within 45s"
        analysis = final_state["sets"]["1"]["analysis"]
        assert analysis["detected_lift"] == "ohp"
        assert analysis["rep_count"] == 5
        assert analysis["safety"]["failure_risk"] is True
        assert len(analysis["next_set_watch_cue"]["headline"].split()) <= 4

        # Verify Spotter Q&A endpoint seeks to backward trunk lean fault
        qa_r = client.post(
            "/api/session/GOLD01/ask",
            json={"set_number": 1, "question": "When did my back arch or lean backward?"},
        )
        assert qa_r.status_code == 200
        qa = qa_r.json()
        assert "side" in qa["planes"]
        assert qa["seek_sec"] > 0.0

        # Verify built SPA index.html is served on frontend routes when dist/ exists
        dist_index = BACKEND_DIR.parent / "frontend" / "dist" / "index.html"
        if dist_index.exists():
            spa_r = client.get("/workout")
            assert spa_r.status_code == 200
            assert "text/html" in spa_r.headers.get("content-type", "")
