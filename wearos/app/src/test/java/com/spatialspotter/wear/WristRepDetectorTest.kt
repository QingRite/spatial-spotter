package com.spatialspotter.wear

import com.spatialspotter.wear.sensor.WristRepDetector
import org.junit.Assert.assertEquals
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

class WristRepDetectorTest {

    @Test
    fun detectsCleanOverheadPressRepsAndIgnoresMicroJitter() {
        val detector = WristRepDetector()
        // Simulate gravity pointing along Z axis so world vertical is Z
        detector.updateGravity(0f, 0f, 9.81f)

        var timestampMs = 0L
        var detectedCount = 0

        // 1) Low-amplitude noise (should count 0 reps)
        repeat(100) { i ->
            timestampMs += 20L
            val noise = (0.35 * sin(i * 0.4)).toFloat()
            val rep = detector.onLinearAcceleration(0f, 0f, noise, timestampMs)
            if (rep != null) detectedCount = rep
        }
        assertEquals(0, detectedCount)

        // 2) Five clean 1.8s lifting reps (~2.6 m/s^2 peak vertical acceleration)
        val samplesPerRep = 90 // 90 * 20ms = 1.8s per rep
        repeat(5) {
            for (s in 0 until samplesPerRep) {
                timestampMs += 20L
                val phase = (2.0 * PI * s) / samplesPerRep
                val verticalAccel = (2.8 * sin(phase)).toFloat()
                val rep = detector.onLinearAcceleration(0f, 0f, verticalAccel, timestampMs)
                if (rep != null) detectedCount = rep
            }
        }

        assertEquals(5, detectedCount)
        assertEquals(5, detector.estimatedRepCount)

        // 3) Reset clears counter cleanly for next set
        detector.reset()
        assertEquals(0, detector.estimatedRepCount)
    }
}
