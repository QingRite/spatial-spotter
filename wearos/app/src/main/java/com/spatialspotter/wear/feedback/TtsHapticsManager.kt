package com.spatialspotter.wear.feedback

import android.content.Context
import android.media.AudioAttributes
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import android.util.Log
import com.spatialspotter.wear.data.CuePriority
import java.util.Locale
import java.util.UUID

/**
 * Manages Wear OS priority-scaled `VibrationEffect` haptics and Android `TextToSpeech` coaching audio.
 */
class TtsHapticsManager(context: Context) : TextToSpeech.OnInitListener {

    private val appContext = context.applicationContext

    private val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = appContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
        vm?.defaultVibrator
    } else {
        @Suppress("DEPRECATION")
        appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

    private var tts: TextToSpeech? = null

    @Volatile
    private var ttsReady: Boolean = false

    @Volatile
    private var released: Boolean = false

    private var pendingSpeech: String? = null

    init {
        try {
            tts = TextToSpeech(appContext, this)
        } catch (ex: Exception) {
            Log.w(TAG, "Failed to initialize TextToSpeech: ${ex.message}")
        }
    }

    override fun onInit(status: Int) {
        if (released) return
        if (status == TextToSpeech.SUCCESS) {
            val engine = tts ?: return
            val langResult = engine.setLanguage(Locale.US)
            if (langResult == TextToSpeech.LANG_MISSING_DATA ||
                langResult == TextToSpeech.LANG_NOT_SUPPORTED
            ) {
                engine.setLanguage(Locale.getDefault())
            }
            engine.setSpeechRate(1.05f)
            engine.setPitch(1.0f)
            engine.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            ttsReady = true

            val queued = pendingSpeech
            pendingSpeech = null
            if (!queued.isNullOrBlank()) {
                speakInternal(queued)
            }
        } else {
            Log.w(TAG, "TTS initialization failed with status=$status")
        }
    }

    /** Short crisp tick for 3 - 2 - 1 countdown beats. */
    fun playCountdownTick() {
        vibrateOneShot(durationMs = 55L, amplitude = 185)
    }

    /** Strong unmistakable buzz when recording starts (GO!). */
    fun playCountdownGo() {
        vibrateOneShot(durationMs = 280L, amplitude = 255)
    }

    /** Subtle wrist-IMU live rep confirmation tick during active recording. */
    fun playRepTick() {
        vibrateOneShot(durationMs = 30L, amplitude = 115)
    }

    /** Distinct two-step stop vibration on STOP_RECORDING. */
    fun playStopRecording() {
        vibrateWaveform(
            timings = longArrayOf(0L, 140L, 70L, 65L),
            amplitudes = intArrayOf(0, 225, 0, 145),
        )
    }

    /** Double-tap error buzz on SET_CANCELLED. */
    fun playCancelledError() {
        vibrateWaveform(
            timings = longArrayOf(0L, 100L, 80L, 100L),
            amplitudes = intArrayOf(0, 255, 0, 255),
        )
    }

    /** Priority-scaled haptic pattern on WATCH_CUE delivery. */
    fun playCueHaptic(priority: CuePriority) {
        when (priority) {
            CuePriority.INFO -> vibrateWaveform(
                timings = longArrayOf(0L, 150L),
                amplitudes = intArrayOf(0, 195),
            )

            CuePriority.WARNING -> vibrateWaveform(
                timings = longArrayOf(0L, 160L, 95L, 160L),
                amplitudes = intArrayOf(0, 230, 0, 230),
            )

            CuePriority.CRITICAL -> vibrateWaveform(
                timings = longArrayOf(0L, 190L, 85L, 190L, 85L, 270L),
                amplitudes = intArrayOf(0, 255, 0, 255, 0, 255),
            )
        }
    }

    fun speakCue(text: String, ttsEnabled: Boolean) {
        if (!ttsEnabled || released) return
        val clean = text.trim()
        if (clean.isEmpty()) return

        if (ttsReady) {
            speakInternal(clean)
        } else {
            pendingSpeech = clean
        }
    }

    fun stopSpeech() {
        pendingSpeech = null
        runCatching { tts?.stop() }
    }

    fun release() {
        released = true
        pendingSpeech = null
        runCatching { vibrator?.cancel() }
        runCatching {
            tts?.stop()
            tts?.shutdown()
        }
        tts = null
        ttsReady = false
    }

    private fun speakInternal(text: String) {
        runCatching {
            tts?.speak(
                text,
                TextToSpeech.QUEUE_FLUSH,
                null,
                "spotter-cue-${UUID.randomUUID()}"
            )
        }.onFailure {
            Log.w(TAG, "TTS speak failed: ${it.message}")
        }
    }

    private fun vibrateOneShot(durationMs: Long, amplitude: Int) {
        val v = vibrator ?: return
        if (!v.hasVibrator()) return
        val amp = if (v.hasAmplitudeControl()) amplitude.coerceIn(1, 255) else VibrationEffect.DEFAULT_AMPLITUDE
        runCatching {
            v.vibrate(VibrationEffect.createOneShot(durationMs, amp))
        }
    }

    private fun vibrateWaveform(timings: LongArray, amplitudes: IntArray) {
        val v = vibrator ?: return
        if (!v.hasVibrator()) return
        runCatching {
            val effect = if (v.hasAmplitudeControl()) {
                VibrationEffect.createWaveform(timings, amplitudes, -1)
            } else {
                VibrationEffect.createWaveform(timings, -1)
            }
            v.vibrate(effect)
        }
    }

    companion object {
        private const val TAG = "TtsHapticsManager"
    }
}
