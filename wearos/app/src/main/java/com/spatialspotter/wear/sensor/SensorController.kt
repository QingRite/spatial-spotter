package com.spatialspotter.wear.sensor

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import com.spatialspotter.wear.data.WatchPhase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.roundToInt
import kotlin.random.Random

/**
 * Coordinates Wear OS body sensors (`TYPE_HEART_RATE`) and recording-only wrist IMU
 * (`TYPE_LINEAR_ACCELERATION` + optional `TYPE_GRAVITY`), plus an emulator-friendly HR simulator.
 */
class SensorController(
    context: Context,
    private val onHeartRateEmit: (Int) -> Unit,
    private val onEstimatedRepDetected: (Int) -> Unit,
) : SensorEventListener {

    private val appContext = context.applicationContext
    private val sensorManager = appContext.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val heartRateSensor: Sensor? = sensorManager.getDefaultSensor(Sensor.TYPE_HEART_RATE)
    private val linearAccelSensor: Sensor? = sensorManager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)
    private val gravitySensor: Sensor? = sensorManager.getDefaultSensor(Sensor.TYPE_GRAVITY)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val repDetector = WristRepDetector()

    val hasHeartRateHardware: Boolean get() = heartRateSensor != null
    val hasLinearAccelHardware: Boolean get() = linearAccelSensor != null

    private val _currentBpm = MutableStateFlow<Int?>(null)
    val currentBpm: StateFlow<Int?> = _currentBpm.asStateFlow()

    private val _estimatedReps = MutableStateFlow(0)
    val estimatedReps: StateFlow<Int> = _estimatedReps.asStateFlow()

    @Volatile
    private var simulateHrEnabled: Boolean = false

    @Volatile
    private var wristImuEnabled: Boolean = true

    @Volatile
    private var activePhase: WatchPhase = WatchPhase.READY

    private var hrSensorRegistered: Boolean = false
    private var imuRegistered: Boolean = false
    private var simJob: Job? = null

    private var lastHrEmitElapsedMs: Long = 0L
    private var lastEmittedBpm: Int? = null
    private var simulatedBpmValue: Double = 102.0

    fun hasBodySensorsPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            appContext,
            Manifest.permission.BODY_SENSORS
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun setSimulateHr(enabled: Boolean) {
        if (simulateHrEnabled == enabled && (enabled == (simJob?.isActive == true))) return
        simulateHrEnabled = enabled
        refreshHeartRateSource()
    }

    fun setWristImuEnabled(enabled: Boolean) {
        wristImuEnabled = enabled
        updateImuRegistration()
    }

    fun onPermissionChanged() {
        refreshHeartRateSource()
    }

    fun setActivePhase(phase: WatchPhase) {
        activePhase = phase
        if (phase == WatchPhase.COUNTDOWN || phase == WatchPhase.READY || phase == WatchPhase.CANCELLED) {
            resetEstimatedReps()
        }
        updateImuRegistration()
    }

    fun resetEstimatedReps() {
        repDetector.reset()
        _estimatedReps.value = 0
    }

    fun startHeartRate() {
        refreshHeartRateSource()
    }

    private fun refreshHeartRateSource() {
        if (simulateHrEnabled) {
            unregisterHeartRateSensor()
            startSimulatedHeartRate()
        } else {
            stopSimulatedHeartRate()
            registerHeartRateSensorIfAllowed()
        }
    }

    private fun registerHeartRateSensorIfAllowed() {
        val sensor = heartRateSensor ?: return
        if (!hasBodySensorsPermission()) {
            unregisterHeartRateSensor()
            return
        }
        if (hrSensorRegistered) return

        val ok = sensorManager.registerListener(this, sensor, SensorManager.SENSOR_DELAY_NORMAL)
        hrSensorRegistered = ok
        Log.d(TAG, "Registered TYPE_HEART_RATE listener: $ok")
    }

    private fun unregisterHeartRateSensor() {
        if (!hrSensorRegistered) return
        heartRateSensor?.let { sensorManager.unregisterListener(this, it) }
        hrSensorRegistered = false
    }

    private fun startSimulatedHeartRate() {
        if (simJob?.isActive == true) return
        simJob = scope.launch {
            while (isActive) {
                val target = when (activePhase) {
                    WatchPhase.RECORDING -> 148.0
                    WatchPhase.COUNTDOWN -> 124.0
                    WatchPhase.UPLOADING, WatchPhase.ANALYZING -> 132.0
                    WatchPhase.CUE -> 118.0
                    WatchPhase.READY, WatchPhase.CANCELLED -> 102.0
                }
                val drift = (target - simulatedBpmValue) * 0.28
                val jitter = Random.nextDouble(-2.5, 2.5)
                simulatedBpmValue = (simulatedBpmValue + drift + jitter).coerceIn(72.0, 178.0)
                val bpm = simulatedBpmValue.roundToInt()

                _currentBpm.value = bpm
                lastEmittedBpm = bpm
                lastHrEmitElapsedMs = SystemClock.elapsedRealtime()
                onHeartRateEmit(bpm)

                delay(SIMULATED_HR_INTERVAL_MS)
            }
        }
    }

    private fun stopSimulatedHeartRate() {
        simJob?.cancel()
        simJob = null
    }

    private fun updateImuRegistration() {
        val shouldRun = activePhase == WatchPhase.RECORDING && wristImuEnabled && linearAccelSensor != null
        if (shouldRun && !imuRegistered) {
            repDetector.reset()
            _estimatedReps.value = 0
            gravitySensor?.let {
                sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
            }
            linearAccelSensor?.let {
                imuRegistered = sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
            }
            Log.d(TAG, "Registered wrist IMU rep detector: $imuRegistered")
        } else if (!shouldRun && imuRegistered) {
            linearAccelSensor?.let { sensorManager.unregisterListener(this, it) }
            gravitySensor?.let { sensorManager.unregisterListener(this, it) }
            imuRegistered = false
            Log.d(TAG, "Unregistered wrist IMU rep detector")
        }
    }

    override fun onSensorChanged(event: SensorEvent?) {
        event ?: return
        when (event.sensor.type) {
            Sensor.TYPE_HEART_RATE -> handleHeartRateEvent(event)
            Sensor.TYPE_GRAVITY -> {
                if (event.values.size >= 3) {
                    repDetector.updateGravity(event.values[0], event.values[1], event.values[2])
                }
            }
            Sensor.TYPE_LINEAR_ACCELERATION -> {
                if (activePhase == WatchPhase.RECORDING && event.values.size >= 3) {
                    val tsMs = event.timestamp / 1_000_000L
                    val newCount = repDetector.onLinearAcceleration(
                        ax = event.values[0],
                        ay = event.values[1],
                        az = event.values[2],
                        timestampMs = tsMs,
                    )
                    if (newCount != null) {
                        _estimatedReps.value = newCount
                        onEstimatedRepDetected(newCount)
                    }
                }
            }
        }
    }

    private fun handleHeartRateEvent(event: SensorEvent) {
        if (simulateHrEnabled) return
        if (event.accuracy == SensorManager.SENSOR_STATUS_UNRELIABLE ||
            event.accuracy == SensorManager.SENSOR_STATUS_NO_CONTACT
        ) {
            return
        }
        val raw = event.values.firstOrNull() ?: return
        val bpm = raw.roundToInt()
        if (bpm !in 30..240) return

        _currentBpm.value = bpm
        val nowMs = SystemClock.elapsedRealtime()
        val elapsed = nowMs - lastHrEmitElapsedMs
        val changed = lastEmittedBpm != bpm

        // Throttle to ~1 Hz when BPM changes, or refresh every 2 seconds while active
        if ((changed && elapsed >= HR_THROTTLE_MS) || elapsed >= HR_REFRESH_MS) {
            lastHrEmitElapsedMs = nowMs
            lastEmittedBpm = bpm
            onHeartRateEmit(bpm)
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
        // Accuracy gating is enforced per-sample in handleHeartRateEvent
    }

    fun release() {
        stopSimulatedHeartRate()
        sensorManager.unregisterListener(this)
        hrSensorRegistered = false
        imuRegistered = false
        scope.cancel()
    }

    companion object {
        private const val TAG = "SensorController"
        private const val HR_THROTTLE_MS = 1_000L
        private const val HR_REFRESH_MS = 2_000L
        private const val SIMULATED_HR_INTERVAL_MS = 1_500L
    }
}
