package com.spatialspotter.wear

import com.spatialspotter.wear.data.CuePriority
import com.spatialspotter.wear.data.IncomingWatchEvent
import com.spatialspotter.wear.data.WatchProtocol
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchProtocolTest {

    @Test
    fun buildWatchWebSocketUrl_normalizesCloudRunAndLocalHosts() {
        assertEquals(
            "wss://smart-rack-abc123-as.a.run.app/ws/RACK01/watch",
            WatchProtocol.buildWatchWebSocketUrl("https://smart-rack-abc123-as.a.run.app/", "rack01")
        )
        assertEquals(
            "wss://smart-rack-abc123-as.a.run.app/ws/GYM02/watch",
            WatchProtocol.buildWatchWebSocketUrl("smart-rack-abc123-as.a.run.app", " gym02 ")
        )
        assertEquals(
            "ws://10.0.2.2:8080/ws/RACK01/watch",
            WatchProtocol.buildWatchWebSocketUrl("http://10.0.2.2:8080", "")
        )
        assertEquals(
            "ws://192.168.1.44:8080/ws/RACK09/watch",
            WatchProtocol.buildWatchWebSocketUrl("192.168.1.44:8080", "rack09")
        )
        assertEquals(
            "wss://smart-rack.a.run.app/ws/RACK01/watch",
            WatchProtocol.buildWatchWebSocketUrl("wss://smart-rack.a.run.app/ws/OLD/dashboard", "RACK01")
        )
    }

    @Test
    fun encodeOutgoingMessages_matchExactBackendContract() {
        val pong = JSONObject(WatchProtocol.encodePong(1730000000.5))
        assertEquals("PONG", pong.getString("type"))
        assertEquals(1730000000.5, pong.getDouble("ts"), 0.001)

        val hr = JSONObject(WatchProtocol.encodeWatchHr(142))
        assertEquals("WATCH_HR", hr.getString("type"))
        assertEquals(142, hr.getInt("bpm"))
    }

    @Test
    fun parseIncoming_handlesAllEightBackendMessages() {
        val ping = WatchProtocol.parseIncoming("""{"type":"PING","ts":1730000000.0}""")
        assertTrue(ping is IncomingWatchEvent.Ping)
        assertEquals(1730000000.0, (ping as IncomingWatchEvent.Ping).ts, 0.001)

        val state = WatchProtocol.parseIncoming(
            """
            {
              "type": "STATE",
              "state": {
                "capture_state": "idle",
                "current_set_number": 2,
                "plan_target": {
                  "exercise": "Seated Dumbbell Shoulder Press",
                  "reps": "8",
                  "weight": "2x8 kg"
                },
                "sets": {}
              }
            }
            """.trimIndent()
        ) as IncomingWatchEvent.StateSync
        assertEquals("idle", state.captureState)
        assertEquals(2, state.currentSetNumber)
        assertNotNull(state.planTarget)
        assertEquals("Seated Dumbbell Shoulder Press", state.planTarget?.exercise)
        assertEquals("8", state.planTarget?.reps)
        assertEquals("2x8 kg", state.planTarget?.weight)

        val start = WatchProtocol.parseIncoming(
            """{"type":"START_COUNTDOWN","set_number":1,"countdown_sec":3,"server_now":100.0,"start_at":103.0}"""
        ) as IncomingWatchEvent.StartCountdown
        assertEquals(1, start.setNumber)
        assertEquals(3, start.countdownSec)
        assertEquals(103.0, start.startAt!!, 0.001)

        val stop = WatchProtocol.parseIncoming("""{"type":"STOP_RECORDING","set_number":1}""")
        assertEquals(IncomingWatchEvent.StopRecording(1), stop)

        val cancelled = WatchProtocol.parseIncoming(
            """{"type":"SET_CANCELLED","set_number":1,"reason":"Stopped early"}"""
        ) as IncomingWatchEvent.SetCancelled
        assertEquals("Stopped early", cancelled.reason)

        val jobStarted = WatchProtocol.parseIncoming("""{"type":"JOB_STARTED","set_number":2}""")
        assertEquals(IncomingWatchEvent.JobStarted(2), jobStarted)

        val cueEvent = WatchProtocol.parseIncoming(
            """
            {
              "type": "WATCH_CUE",
              "set_number": 1,
              "rep_count": 5,
              "cue": {
                "headline": "Ribs down",
                "cue_text": "Brace core and keep ribs down—no backward lean.",
                "priority": "critical"
              }
            }
            """.trimIndent()
        ) as IncomingWatchEvent.WatchCueEvent
        assertEquals(1, cueEvent.setNumber)
        assertEquals(5, cueEvent.repCount)
        assertEquals("Ribs down", cueEvent.cue.headline)
        assertEquals(CuePriority.CRITICAL, cueEvent.cue.priority)

        val jobComplete = WatchProtocol.parseIncoming(
            """
            {
              "type": "JOB_COMPLETE",
              "set_number": 1,
              "set_result": {
                "analysis": {
                  "overall_score": 84,
                  "rep_count": 5,
                  "safety": {"failure_risk": true},
                  "next_set_watch_cue": {
                    "headline": "Ribs down",
                    "cue_text": "Brace core.",
                    "priority": "warning"
                  }
                }
              }
            }
            """.trimIndent()
        ) as IncomingWatchEvent.JobComplete
        assertEquals(84, jobComplete.overallScore)
        assertEquals(5, jobComplete.repCount)
        assertTrue(jobComplete.failureRisk)
        assertEquals(CuePriority.WARNING, jobComplete.cue?.priority)
    }

    @Test
    fun parseIncoming_ignoresUnknownOrMalformedJsonSafely() {
        assertNull(WatchProtocol.parseIncoming("not-json"))
        assertNull(WatchProtocol.parseIncoming("""{"type":"UNKNOWN_EVENT"}"""))
    }
}
