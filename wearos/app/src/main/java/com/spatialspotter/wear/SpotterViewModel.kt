package com.spatialspotter.wear

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.spatialspotter.wear.data.ConnectionState
import com.spatialspotter.wear.data.CuePriority
import com.spatialspotter.wear.data.IncomingWatchEvent
import com.spatialspotter.wear.data.PlanTarget
import com.spatialspotter.wear.data.SettingsRepository
import com.spatialspotter.wear.data.WatchCuePayload
import com.spatialspotter.wear.data.WatchPhase
import com.spatialspotter.wear.data.WatchProtocol
import com.spatialspotter.wear.feedback.TtsHapticsManager
import com.spatialspotter.wear.network.WatchWebSocketClient
import com.spatialspotter.wear.sensor.SensorController
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

data class SpotterUiState(
    val serverUrl: String = BuildConfig.DEFAULT_SERVER_URL,
    val roomCode: String = BuildConfig.DEFAULT_ROOM_CODE,
    val ttsEnabled: Boolean = true,
    val simulateHr: Boolean = false,
    val wristImuEnabled: Boolean = true,
    val hasBodySensorsPermission: Boolean = false,
    val hasHeartRateHardware: Boolean = true,
    val connectionState: ConnectionState = ConnectionState.DISCONNECTED,
    val lastError: String? = null,
    val activeEndpoint: String? = null,
    val phase: WatchPhase = WatchPhase.READY,
    val currentSetNumber: Int = 1,
    val planTarget: PlanTarget? = null,
    val liveBpm: Int? = null,
    val countdownRemaining: Int = 0,
    val countdownTotal: Int = 3,
    val showGoFlash: Boolean = false,
    val recordingElapsedSec: Int = 0,
    val estimatedReps: Int = 0,
    val verifiedRepCount: Int? = null,
    val activeCue: WatchCuePayload? = null,
    val cueSetNumber: Int? = null,
    val overallScore: Int? = null,
    val failureRisk: Boolean = false,
    val cancelledReason: String? = null,
) {
    val keepScreenOn: Boolean
        get() = phase == WatchPhase.COUNTDOWN ||
            phase == WatchPhase.RECORDING ||
            phase == WatchPhase.UPLOADING ||
            phase == WatchPhase.ANALYZING ||
            phase == WatchPhase.CUE
}

class SpotterViewModel(application: Application) : AndroidViewModel(application) {

    private val settingsRepository = SettingsRepository(application)
    private val webSocketClient = WatchWebSocketClient()
    private val ttsHaptics = TtsHapticsManager(application)
    private val sensorController = SensorController(
        context = application,
        onHeartRateEmit = { bpm ->
            webSocketClient.sendHeartRate(bpm)
        },
        onEstimatedRepDetected = { _ ->
            ttsHaptics.playRepTick()
        },
    )

    private val _uiState = MutableStateFlow(
        SpotterUiState(
            hasBodySensorsPermission = sensorController.hasBodySensorsPermission(),
            hasHeartRateHardware = sensorController.hasHeartRateHardware,
        )
    )
    val uiState: StateFlow<SpotterUiState> = _uiState.asStateFlow()

    private var initialSettingsApplied = false
    private var countdownJob: Job? = null
    private var recordingTimerJob: Job? = null
    private var cancelledResetJob: Job? = null

    init {
        observeSettings()
        observeWebSocket()
        observeSensors()
        sensorController.startHeartRate()
    }

    private fun observeSettings() {
        viewModelScope.launch {
            settingsRepository.settingsFlow.collect { settings ->
                _uiState.update { state ->
                    state.copy(
                        serverUrl = settings.serverUrl,
                        roomCode = settings.roomCode,
                        ttsEnabled = settings.ttsEnabled,
                        simulateHr = settings.simulateHr,
                        wristImuEnabled = settings.wristImuEnabled,
                    )
                }
                sensorController.setSimulateHr(settings.simulateHr)
                sensorController.setWristImuEnabled(settings.wristImuEnabled)
                if (!settings.ttsEnabled) {
                    ttsHaptics.stopSpeech()
                }

                // Auto-connect on launch once user has saved a non-placeholder server URL
                if (!initialSettingsApplied) {
                    initialSettingsApplied = true
                    if (!isPlaceholderServerUrl(settings.serverUrl)) {
                        webSocketClient.connect(settings.serverUrl, settings.roomCode)
                    }
                }
            }
        }
    }

    private fun observeWebSocket() {
        viewModelScope.launch {
            webSocketClient.connectionState.collect { connState ->
                _uiState.update { it.copy(connectionState = connState) }
                if (connState == ConnectionState.CONNECTED) {
                    // Push latest valid BPM immediately so dashboard TopBar updates right away
                    sensorController.currentBpm.value?.let { bpm ->
                        webSocketClient.sendHeartRate(bpm)
                    }
                }
            }
        }

        viewModelScope.launch {
            webSocketClient.lastError.collect { err ->
                _uiState.update { it.copy(lastError = err) }
            }
        }

        viewModelScope.launch {
            webSocketClient.activeEndpoint.collect { endpoint ->
                _uiState.update { it.copy(activeEndpoint = endpoint) }
            }
        }

        viewModelScope.launch {
            webSocketClient.events.collect { event ->
                handleIncomingEvent(event)
            }
        }
    }

    private fun observeSensors() {
        viewModelScope.launch {
            sensorController.currentBpm.collect { bpm ->
                _uiState.update { it.copy(liveBpm = bpm) }
            }
        }

        viewModelScope.launch {
            sensorController.estimatedReps.collect { reps ->
                _uiState.update { it.copy(estimatedReps = reps) }
            }
        }
    }

    fun onBodySensorsPermissionResult(granted: Boolean) {
        _uiState.update {
            it.copy(hasBodySensorsPermission = granted || sensorController.hasBodySensorsPermission())
        }
        sensorController.onPermissionChanged()
    }

    fun refreshPermissionState() {
        val granted = sensorController.hasBodySensorsPermission()
        _uiState.update { it.copy(hasBodySensorsPermission = granted) }
        sensorController.onPermissionChanged()
    }

    fun connect() {
        val state = _uiState.value
        webSocketClient.connect(state.serverUrl, state.roomCode)
    }

    fun disconnect() {
        webSocketClient.disconnect("User disconnected")
    }

    fun toggleConnection() {
        when (_uiState.value.connectionState) {
            ConnectionState.DISCONNECTED -> connect()
            ConnectionState.CONNECTING,
            ConnectionState.CONNECTED,
            ConnectionState.RECONNECTING -> disconnect()
        }
    }

    fun updateServerUrl(newUrl: String) {
        val cleaned = newUrl.trim()
        if (cleaned.isEmpty()) return
        viewModelScope.launch {
            settingsRepository.setServerUrl(cleaned)
            val wasActive = _uiState.value.connectionState != ConnectionState.DISCONNECTED
            if (wasActive) {
                webSocketClient.connect(cleaned, _uiState.value.roomCode)
            }
        }
    }

    fun updateRoomCode(newRoomCode: String) {
        val normalized = WatchProtocol.normalizeRoomCode(newRoomCode)
        viewModelScope.launch {
            settingsRepository.setRoomCode(normalized)
            val wasActive = _uiState.value.connectionState != ConnectionState.DISCONNECTED
            if (wasActive) {
                webSocketClient.connect(_uiState.value.serverUrl, normalized)
            }
        }
    }

    /**
     * Supports launching via `adb shell am start ... --es server_url ... --es room_code ... --ez simulate_hr true`
     * so Pixel Watch / Emulator setup can be scripted in a single command.
     */
    fun applyLaunchExtras(
        serverUrl: String?,
        roomCode: String?,
        simulateHr: Boolean?,
        autoConnect: Boolean = true,
    ) {
        if (serverUrl.isNullOrBlank() && roomCode.isNullOrBlank() && simulateHr == null) return
        viewModelScope.launch {
            settingsRepository.applyConnectionConfig(serverUrl, roomCode)
            if (simulateHr != null) {
                settingsRepository.setSimulateHr(simulateHr)
            }
            if (autoConnect) {
                val targetUrl = serverUrl?.trim()?.takeIf { it.isNotEmpty() } ?: _uiState.value.serverUrl
                val targetRoom = roomCode?.trim()?.takeIf { it.isNotEmpty() }
                    ?.let(WatchProtocol::normalizeRoomCode)
                    ?: _uiState.value.roomCode
                if (!isPlaceholderServerUrl(targetUrl)) {
                    webSocketClient.connect(targetUrl, targetRoom)
                }
            }
        }
    }

    fun setTtsEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepository.setTtsEnabled(enabled)
        }
        if (!enabled) {
            ttsHaptics.stopSpeech()
        }
    }

    fun toggleTts() {
        setTtsEnabled(!_uiState.value.ttsEnabled)
    }

    fun setSimulateHr(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepository.setSimulateHr(enabled)
        }
    }

    fun setWristImuEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepository.setWristImuEnabled(enabled)
        }
    }

    fun replayActiveCueAudio() {
        val state = _uiState.value
        val text = state.activeCue?.cueText ?: return
        ttsHaptics.speakCue(text, ttsEnabled = true)
    }

    fun dismissCueToReady() {
        ttsHaptics.stopSpeech()
        _uiState.update {
            it.copy(
                phase = WatchPhase.READY,
                cancelledReason = null,
            )
        }
        sensorController.setActivePhase(WatchPhase.READY)
    }

    fun runLocalCueSelfTest() {
        ttsHaptics.playCueHaptic(CuePriority.WARNING)
        ttsHaptics.speakCue(
            "Brace core and keep ribs down—no backward lean.",
            ttsEnabled = _uiState.value.ttsEnabled,
        )
    }

    internal fun handleIncomingEvent(event: IncomingWatchEvent) {
        when (event) {
            is IncomingWatchEvent.Ping -> {
                // Already replied immediately with PONG in WatchWebSocketClient
            }

            is IncomingWatchEvent.StateSync -> handleStateSync(event)
            is IncomingWatchEvent.StartCountdown -> handleStartCountdown(event)
            is IncomingWatchEvent.StopRecording -> handleStopRecording(event)
            is IncomingWatchEvent.SetCancelled -> handleSetCancelled(event)
            is IncomingWatchEvent.JobStarted -> handleJobStarted(event)
            is IncomingWatchEvent.WatchCueEvent -> handleWatchCue(event)
            is IncomingWatchEvent.JobComplete -> handleJobComplete(event)
        }
    }

    private fun handleStateSync(event: IncomingWatchEvent.StateSync) {
        val current = _uiState.value
        val currentPhase = current.phase

        // Always keep plan target and set number synced
        val nextPhase: WatchPhase = when (event.captureState) {
            "recording" -> {
                // Backend sends STATE(recording) right after START_COUNTDOWN: never interrupt countdown!
                if (currentPhase == WatchPhase.COUNTDOWN) {
                    WatchPhase.COUNTDOWN
                } else {
                    WatchPhase.RECORDING
                }
            }

            "countdown" -> {
                if (currentPhase == WatchPhase.COUNTDOWN) WatchPhase.COUNTDOWN else WatchPhase.READY
            }

            "uploading" -> WatchPhase.UPLOADING

            "analyzing" -> WatchPhase.ANALYZING

            "idle" -> {
                when (currentPhase) {
                    // Preserve active Cue screen until athlete dismisses or next set starts,
                    // UNLESS session was cleared (no sets & back to set 1)
                    WatchPhase.CUE -> {
                        if (!event.hasAnySets && event.currentSetNumber == 1) {
                            WatchPhase.READY
                        } else {
                            WatchPhase.CUE
                        }
                    }
                    // Let brief "Set Cancelled" screen finish its 3-second display
                    WatchPhase.CANCELLED -> WatchPhase.CANCELLED
                    // If recording/countdown was cleared remotely
                    else -> WatchPhase.READY
                }
            }

            else -> currentPhase
        }

        val sessionCleared = event.captureState == "idle" &&
            !event.hasAnySets &&
            event.currentSetNumber == 1

        if (nextPhase == WatchPhase.RECORDING && currentPhase != WatchPhase.RECORDING) {
            startRecordingTimer()
        } else if (nextPhase != WatchPhase.RECORDING && nextPhase != WatchPhase.COUNTDOWN) {
            recordingTimerJob?.cancel()
            recordingTimerJob = null
        }

        _uiState.update { state ->
            state.copy(
                currentSetNumber = event.currentSetNumber,
                planTarget = event.planTarget,
                phase = nextPhase,
                activeCue = if (sessionCleared) null else state.activeCue,
                overallScore = if (sessionCleared) null else state.overallScore,
                verifiedRepCount = when {
                    sessionCleared -> null
                    state.verifiedRepCount != null -> state.verifiedRepCount
                    else -> event.latestCompletedReps
                },
                failureRisk = if (sessionCleared) false else state.failureRisk,
            )
        }
        sensorController.setActivePhase(nextPhase)
    }

    private fun handleStartCountdown(event: IncomingWatchEvent.StartCountdown) {
        cancelPhaseJobs()
        ttsHaptics.stopSpeech()

        val countdownSec = if (event.serverNow != null && event.startAt != null) {
            (event.startAt - event.serverNow).roundToInt().coerceIn(1, 10)
        } else {
            event.countdownSec.coerceIn(1, 10)
        }

        sensorController.resetEstimatedReps()
        sensorController.setActivePhase(WatchPhase.COUNTDOWN)

        _uiState.update { state ->
            state.copy(
                phase = WatchPhase.COUNTDOWN,
                currentSetNumber = event.setNumber,
                countdownTotal = countdownSec,
                countdownRemaining = countdownSec,
                showGoFlash = false,
                recordingElapsedSec = 0,
                estimatedReps = 0,
                verifiedRepCount = null,
                activeCue = null,
                cueSetNumber = null,
                overallScore = null,
                failureRisk = false,
                cancelledReason = null,
            )
        }

        countdownJob = viewModelScope.launch {
            for (rem in countdownSec downTo 1) {
                _uiState.update { it.copy(countdownRemaining = rem, showGoFlash = false) }
                ttsHaptics.playCountdownTick()
                delay(1_000L)
            }

            // GO!
            _uiState.update { it.copy(countdownRemaining = 0, showGoFlash = true) }
            ttsHaptics.playCountdownGo()
            delay(380L)

            _uiState.update {
                it.copy(
                    phase = WatchPhase.RECORDING,
                    showGoFlash = false,
                    recordingElapsedSec = 0,
                )
            }
            sensorController.setActivePhase(WatchPhase.RECORDING)
            startRecordingTimer()
        }
    }

    private fun handleStopRecording(event: IncomingWatchEvent.StopRecording) {
        cancelPhaseJobs()
        ttsHaptics.playStopRecording()
        sensorController.setActivePhase(WatchPhase.UPLOADING)

        _uiState.update { state ->
            state.copy(
                phase = WatchPhase.UPLOADING,
                currentSetNumber = event.setNumber,
                showGoFlash = false,
            )
        }
    }

    private fun handleSetCancelled(event: IncomingWatchEvent.SetCancelled) {
        cancelPhaseJobs()
        ttsHaptics.stopSpeech()
        ttsHaptics.playCancelledError()
        sensorController.resetEstimatedReps()
        sensorController.setActivePhase(WatchPhase.CANCELLED)

        _uiState.update { state ->
            state.copy(
                phase = WatchPhase.CANCELLED,
                currentSetNumber = event.setNumber,
                cancelledReason = event.reason,
                showGoFlash = false,
                estimatedReps = 0,
                recordingElapsedSec = 0,
            )
        }

        cancelledResetJob = viewModelScope.launch {
            delay(CANCELLED_DISPLAY_MS)
            if (_uiState.value.phase == WatchPhase.CANCELLED) {
                _uiState.update {
                    it.copy(
                        phase = WatchPhase.READY,
                        cancelledReason = null,
                    )
                }
                sensorController.setActivePhase(WatchPhase.READY)
            }
        }
    }

    private fun handleJobStarted(event: IncomingWatchEvent.JobStarted) {
        cancelPhaseJobs()
        sensorController.setActivePhase(WatchPhase.ANALYZING)

        _uiState.update { state ->
            state.copy(
                phase = WatchPhase.ANALYZING,
                currentSetNumber = event.setNumber,
                showGoFlash = false,
                cancelledReason = null,
            )
        }
    }

    private fun handleWatchCue(event: IncomingWatchEvent.WatchCueEvent) {
        cancelPhaseJobs()
        sensorController.setActivePhase(WatchPhase.CUE)

        val current = _uiState.value
        val keepScore = if (current.cueSetNumber == event.setNumber) current.overallScore else null

        _uiState.update { state ->
            state.copy(
                phase = WatchPhase.CUE,
                currentSetNumber = event.setNumber,
                cueSetNumber = event.setNumber,
                verifiedRepCount = event.repCount, // Reconcile strictly to authoritative CV count
                activeCue = event.cue,
                overallScore = keepScore,
                showGoFlash = false,
                cancelledReason = null,
            )
        }

        ttsHaptics.playCueHaptic(event.cue.priority)
        ttsHaptics.speakCue(event.cue.cueText, ttsEnabled = current.ttsEnabled)
    }

    private fun handleJobComplete(event: IncomingWatchEvent.JobComplete) {
        val current = _uiState.value
        val needsFallbackCue = current.phase != WatchPhase.CUE && event.cue != null

        if (needsFallbackCue) {
            cancelPhaseJobs()
            sensorController.setActivePhase(WatchPhase.CUE)
        }

        _uiState.update { state ->
            state.copy(
                phase = if (needsFallbackCue) WatchPhase.CUE else state.phase,
                currentSetNumber = event.setNumber,
                cueSetNumber = if (needsFallbackCue || state.cueSetNumber == event.setNumber) {
                    event.setNumber
                } else {
                    state.cueSetNumber
                },
                overallScore = event.overallScore ?: state.overallScore,
                verifiedRepCount = event.repCount ?: state.verifiedRepCount,
                activeCue = if (needsFallbackCue) event.cue else (state.activeCue ?: event.cue),
                failureRisk = event.failureRisk,
            )
        }

        if (needsFallbackCue && event.cue != null) {
            ttsHaptics.playCueHaptic(event.cue.priority)
            ttsHaptics.speakCue(event.cue.cueText, ttsEnabled = current.ttsEnabled)
        }
    }

    private fun startRecordingTimer() {
        recordingTimerJob?.cancel()
        recordingTimerJob = viewModelScope.launch {
            while (isActive && _uiState.value.phase == WatchPhase.RECORDING) {
                delay(1_000L)
                _uiState.update { it.copy(recordingElapsedSec = it.recordingElapsedSec + 1) }
            }
        }
    }

    private fun cancelPhaseJobs() {
        countdownJob?.cancel()
        countdownJob = null
        recordingTimerJob?.cancel()
        recordingTimerJob = null
        cancelledResetJob?.cancel()
        cancelledResetJob = null
    }

    private fun isPlaceholderServerUrl(url: String): Boolean {
        return url.contains("YOUR-HASH", ignoreCase = true) || url.isBlank()
    }

    override fun onCleared() {
        cancelPhaseJobs()
        sensorController.release()
        ttsHaptics.release()
        webSocketClient.shutdown()
        super.onCleared()
    }

    companion object {
        private const val CANCELLED_DISPLAY_MS = 3_000L
    }
}
