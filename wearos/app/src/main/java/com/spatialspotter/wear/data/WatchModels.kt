package com.spatialspotter.wear.data

import org.json.JSONObject
import java.net.URLEncoder

enum class ConnectionState {
    DISCONNECTED,
    CONNECTING,
    CONNECTED,
    RECONNECTING,
}

enum class WatchPhase {
    READY,
    COUNTDOWN,
    RECORDING,
    UPLOADING,
    ANALYZING,
    CANCELLED,
    CUE,
}

enum class CuePriority {
    INFO,
    WARNING,
    CRITICAL;

    companion object {
        fun fromWire(value: String?): CuePriority = when (value?.trim()?.lowercase()) {
            "critical" -> CRITICAL
            "warning" -> WARNING
            else -> INFO
        }
    }
}

data class PlanTarget(
    val exercise: String,
    val reps: String,
    val weight: String,
    val setInExercise: Int? = null,
    val totalSets: Int? = null,
    val restSec: Int? = null,
    val inferredLift: String? = null,
)

data class WatchCuePayload(
    val headline: String,
    val cueText: String,
    val priority: CuePriority,
)

data class WatchSettings(
    val serverUrl: String,
    val roomCode: String,
    val ttsEnabled: Boolean = true,
    val simulateHr: Boolean = false,
    val wristImuEnabled: Boolean = true,
)

sealed interface IncomingWatchEvent {
    data class Ping(val ts: Double) : IncomingWatchEvent

    data class StateSync(
        val captureState: String,
        val currentSetNumber: Int,
        val countdownSec: Int,
        val countdownStartedAt: Double,
        val recordingStartedAt: Double,
        val planTarget: PlanTarget?,
        val latestCompletedSet: Int? = null,
        val latestCompletedReps: Int? = null,
        val latestCompletedScore: Int? = null,
        val latestCompletedCue: WatchCuePayload? = null,
        val hasAnySets: Boolean = false,
    ) : IncomingWatchEvent

    data class StartCountdown(
        val setNumber: Int,
        val countdownSec: Int,
        val serverNow: Double?,
        val startAt: Double?,
    ) : IncomingWatchEvent

    data class StopRecording(val setNumber: Int) : IncomingWatchEvent

    data class SetCancelled(
        val setNumber: Int,
        val reason: String,
    ) : IncomingWatchEvent

    data class JobStarted(val setNumber: Int) : IncomingWatchEvent

    data class WatchCueEvent(
        val setNumber: Int,
        val repCount: Int,
        val cue: WatchCuePayload,
    ) : IncomingWatchEvent

    data class JobComplete(
        val setNumber: Int,
        val overallScore: Int?,
        val repCount: Int?,
        val cue: WatchCuePayload?,
        val failureRisk: Boolean = false,
    ) : IncomingWatchEvent
}

/**
 * Pure JSON & URL protocol helpers matching Spatial Spotter FastAPI backend (`backend/main.py` & `backend/rooms.py`).
 */
object WatchProtocol {

    private val localHostPrefixes = listOf(
        "10.",
        "127.",
        "192.168.",
        "172.16.",
        "172.17.",
        "172.18.",
        "172.19.",
        "172.2",
        "172.30.",
        "172.31.",
        "localhost",
    )

    fun normalizeRoomCode(raw: String?): String {
        val cleaned = (raw ?: "")
            .trim()
            .uppercase()
            .filter { it.isLetterOrDigit() || it == '-' || it == '_' }
            .take(12)
        return cleaned.ifEmpty { "RACK01" }
    }

    /**
     * Converts user-entered server addresses into the exact Wear OS WebSocket endpoint:
     * `wss://<SERVER_HOST>/ws/<ROOM_CODE>/watch` (or `ws://...` for local testing).
     */
    fun buildWatchWebSocketUrl(rawServerUrl: String, rawRoomCode: String): String {
        val room = normalizeRoomCode(rawRoomCode)
        val encodedRoom = URLEncoder.encode(room, "UTF-8")
        var base = rawServerUrl.trim()
        require(base.isNotEmpty()) { "Server URL cannot be empty." }

        // Normalize scheme
        val lower = base.lowercase()
        base = when {
            lower.startsWith("https://") -> "wss://" + base.substring("https://".length)
            lower.startsWith("http://") -> "ws://" + base.substring("http://".length)
            lower.startsWith("wss://") || lower.startsWith("ws://") -> base
            else -> {
                val isLocal = localHostPrefixes.any { lower.startsWith(it) }
                val defaultScheme = if (isLocal) "ws://" else "wss://"
                defaultScheme + base
            }
        }

        // Strip trailing slash and any existing /ws/... suffix if user pasted a full WS URL
        val wsPathIdx = base.indexOf("/ws/", ignoreCase = true)
        if (wsPathIdx > 0) {
            base = base.substring(0, wsPathIdx)
        }
        base = base.trimEnd('/')

        return "$base/ws/$encodedRoom/watch"
    }

    fun encodePong(tsSeconds: Double = System.currentTimeMillis() / 1000.0): String {
        return JSONObject()
            .put("type", "PONG")
            .put("ts", tsSeconds)
            .toString()
    }

    fun encodeWatchHr(bpm: Int): String {
        return JSONObject()
            .put("type", "WATCH_HR")
            .put("bpm", bpm)
            .toString()
    }

    fun parseIncoming(rawJson: String): IncomingWatchEvent? {
        return runCatching {
            val obj = JSONObject(rawJson)
            when (obj.optString("type", "").trim().uppercase()) {
                "PING" -> IncomingWatchEvent.Ping(
                    ts = obj.optDouble("ts", System.currentTimeMillis() / 1000.0)
                )

                "STATE" -> parseStateSync(obj.optJSONObject("state"))

                "START_COUNTDOWN" -> IncomingWatchEvent.StartCountdown(
                    setNumber = obj.optInt("set_number", 1).coerceAtLeast(1),
                    countdownSec = obj.optInt("countdown_sec", 3).coerceIn(1, 10),
                    serverNow = obj.optDoubleOrNull("server_now"),
                    startAt = obj.optDoubleOrNull("start_at"),
                )

                "STOP_RECORDING" -> IncomingWatchEvent.StopRecording(
                    setNumber = obj.optInt("set_number", 1).coerceAtLeast(1)
                )

                "SET_CANCELLED" -> IncomingWatchEvent.SetCancelled(
                    setNumber = obj.optInt("set_number", 1).coerceAtLeast(1),
                    reason = obj.optString("reason", "Set cancelled").ifBlank { "Set cancelled" }
                )

                "JOB_STARTED" -> IncomingWatchEvent.JobStarted(
                    setNumber = obj.optInt("set_number", 1).coerceAtLeast(1)
                )

                "WATCH_CUE" -> {
                    val cueObj = obj.optJSONObject("cue") ?: return null
                    IncomingWatchEvent.WatchCueEvent(
                        setNumber = obj.optInt("set_number", 1).coerceAtLeast(1),
                        repCount = obj.optInt("rep_count", 0).coerceAtLeast(0),
                        cue = parseCue(cueObj),
                    )
                }

                "JOB_COMPLETE" -> parseJobComplete(obj)

                else -> null
            }
        }.getOrNull()
    }

    private fun parseStateSync(stateObj: JSONObject?): IncomingWatchEvent.StateSync? {
        if (stateObj == null) return null

        val targetObj = stateObj.optJSONObject("plan_target")
        val planTarget = targetObj?.let { t ->
            val ex = t.optString("exercise", "").trim()
            if (ex.isEmpty()) {
                null
            } else {
                PlanTarget(
                    exercise = ex,
                    reps = t.optString("reps", "8").trim().ifEmpty { "8" },
                    weight = t.optString("weight", "").trim(),
                    setInExercise = t.optIntOrNull("set_in_exercise"),
                    totalSets = t.optIntOrNull("total_sets"),
                    restSec = t.optIntOrNull("rest_sec"),
                    inferredLift = t.optString("inferred_lift", "").trim().ifEmpty { null },
                )
            }
        }

        // Optionally inspect completed sets so late-joining watches see latest set metadata
        var latestSet: Int? = null
        var latestReps: Int? = null
        var latestScore: Int? = null
        var latestCue: WatchCuePayload? = null
        val setsObj = stateObj.optJSONObject("sets")
        val hasAnySets = setsObj != null && setsObj.length() > 0
        if (setsObj != null) {
            val keys = setsObj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val setEntry = setsObj.optJSONObject(key) ?: continue
                val setNum = setEntry.optInt("set_number", key.toIntOrNull() ?: 0)
                val status = setEntry.optString("status", "")
                val analysis = setEntry.optJSONObject("analysis")
                if (status == "complete" && analysis != null && (latestSet == null || setNum >= latestSet)) {
                    latestSet = setNum
                    latestReps = analysis.optIntOrNull("rep_count")
                    latestScore = analysis.optIntOrNull("overall_score")
                    latestCue = analysis.optJSONObject("next_set_watch_cue")?.let(::parseCue)
                }
            }
        }

        return IncomingWatchEvent.StateSync(
            captureState = stateObj.optString("capture_state", "idle").trim().lowercase(),
            currentSetNumber = stateObj.optInt("current_set_number", 1).coerceAtLeast(1),
            countdownSec = stateObj.optInt("countdown_sec", 3).coerceIn(1, 10),
            countdownStartedAt = stateObj.optDouble("countdown_started_at", 0.0),
            recordingStartedAt = stateObj.optDouble("recording_started_at", 0.0),
            planTarget = planTarget,
            latestCompletedSet = latestSet,
            latestCompletedReps = latestReps,
            latestCompletedScore = latestScore,
            latestCompletedCue = latestCue,
            hasAnySets = hasAnySets,
        )
    }

    private fun parseJobComplete(obj: JSONObject): IncomingWatchEvent.JobComplete {
        val setNumber = obj.optInt("set_number", 1).coerceAtLeast(1)
        val setResult = obj.optJSONObject("set_result")
        val analysis = setResult?.optJSONObject("analysis")
        val overallScore = analysis?.optIntOrNull("overall_score")
        val repCount = analysis?.optIntOrNull("rep_count")
        val cue = analysis?.optJSONObject("next_set_watch_cue")?.let(::parseCue)
        val failureRisk = analysis?.optJSONObject("safety")?.optBoolean("failure_risk", false) ?: false

        return IncomingWatchEvent.JobComplete(
            setNumber = setNumber,
            overallScore = overallScore,
            repCount = repCount,
            cue = cue,
            failureRisk = failureRisk,
        )
    }

    private fun parseCue(cueObj: JSONObject): WatchCuePayload {
        return WatchCuePayload(
            headline = cueObj.optString("headline", "Next set cue").trim().ifEmpty { "Next set cue" },
            cueText = cueObj.optString("cue_text", "").trim(),
            priority = CuePriority.fromWire(cueObj.optString("priority", "info")),
        )
    }

    private fun JSONObject.optDoubleOrNull(key: String): Double? {
        if (!has(key) || isNull(key)) return null
        val v = optDouble(key, Double.NaN)
        return if (v.isNaN()) null else v
    }

    private fun JSONObject.optIntOrNull(key: String): Int? {
        if (!has(key) || isNull(key)) return null
        return runCatching { getInt(key) }.getOrNull()
    }
}
