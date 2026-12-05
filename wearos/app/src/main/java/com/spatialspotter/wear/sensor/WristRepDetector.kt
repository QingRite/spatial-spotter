package com.spatialspotter.wear.sensor

import kotlin.math.sqrt

/**
 * Lightweight low-pass filtered vertical linear-acceleration peak detector.
 *
 * Runs locally on the watch during RECORDING to deliver subtle rep ticks and a live
 * estimated rep count (`~3 reps`). The backend's CV `rep_count` always remains
 * ground truth and replaces this estimate when `WATCH_CUE` arrives.
 */
class WristRepDetector(
    private val lowPassAlpha: Float = 0.20f,
    private val peakThresholdMs2: Float = 1.45f,
    private val troughThresholdMs2: Float = -1.15f,
    private val minHalfRepMs: Long = 250L,
    private val maxRepPhaseMs: Long = 4_500L,
    private val minRepIntervalMs: Long = 850L,
) {
    private var hasGravity: Boolean = false
    private var gravityUx: Float = 0f
    private var gravityUy: Float = 1f
    private var gravityUz: Float = 0f

    private var filteredVertical: Float = 0f
    private var initialized: Boolean = false
    private var peakSeen: Boolean = false
    private var peakTimestampMs: Long = 0L
    private var lastRepTimestampMs: Long = 0L

    var estimatedRepCount: Int = 0
        private set

    fun reset() {
        filteredVertical = 0f
        initialized = false
        peakSeen = false
        peakTimestampMs = 0L
        lastRepTimestampMs = 0L
        estimatedRepCount = 0
    }

    /**
     * Optional gravity vector update (`Sensor.TYPE_GRAVITY`) so vertical acceleration is
     * projected onto the true world vertical axis regardless of wrist pronation/supination.
     */
    fun updateGravity(gx: Float, gy: Float, gz: Float) {
        val norm = sqrt(gx * gx + gy * gy + gz * gz)
        if (norm > 1.0f) {
            gravityUx = gx / norm
            gravityUy = gy / norm
            gravityUz = gz / norm
            hasGravity = true
        }
    }

    /**
     * Feeds a `Sensor.TYPE_LINEAR_ACCELERATION` sample in m/s².
     * Returns the updated rep count when a new rep completes, or `null` otherwise.
     */
    fun onLinearAcceleration(ax: Float, ay: Float, az: Float, timestampMs: Long): Int? {
        val rawVertical = if (hasGravity) {
            ax * gravityUx + ay * gravityUy + az * gravityUz
        } else {
            ay
        }

        filteredVertical = if (!initialized) {
            initialized = true
            rawVertical
        } else {
            lowPassAlpha * rawVertical + (1f - lowPassAlpha) * filteredVertical
        }

        if (!peakSeen) {
            if (filteredVertical >= peakThresholdMs2) {
                peakSeen = true
                peakTimestampMs = timestampMs
            }
            return null
        }

        val elapsedSincePeak = timestampMs - peakTimestampMs
        if (elapsedSincePeak > maxRepPhaseMs) {
            // Timed out waiting for deceleration trough; clear stale peak
            peakSeen = false
            return null
        }

        if (filteredVertical <= troughThresholdMs2 && elapsedSincePeak >= minHalfRepMs) {
            peakSeen = false
            val sinceLastRep = timestampMs - lastRepTimestampMs
            if (lastRepTimestampMs == 0L || sinceLastRep >= minRepIntervalMs) {
                lastRepTimestampMs = timestampMs
                estimatedRepCount += 1
                return estimatedRepCount
            }
        }

        return null
    }
}
