package com.spatialspotter.wear.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.spatialspotter.wear.BuildConfig
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import java.io.IOException

private val Context.watchSettingsDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "spatial_spotter_watch_prefs"
)

class SettingsRepository(private val context: Context) {

    private object Keys {
        val SERVER_URL = stringPreferencesKey("server_url")
        val ROOM_CODE = stringPreferencesKey("room_code")
        val TTS_ENABLED = booleanPreferencesKey("tts_enabled")
        val SIMULATE_HR = booleanPreferencesKey("simulate_hr")
        val WRIST_IMU_ENABLED = booleanPreferencesKey("wrist_imu_enabled")
    }

    val settingsFlow: Flow<WatchSettings> = context.watchSettingsDataStore.data
        .catch { err ->
            if (err is IOException) emit(emptyPreferences()) else throw err
        }
        .map { prefs ->
            WatchSettings(
                serverUrl = prefs[Keys.SERVER_URL]?.takeIf { it.isNotBlank() }
                    ?: BuildConfig.DEFAULT_SERVER_URL,
                roomCode = WatchProtocol.normalizeRoomCode(
                    prefs[Keys.ROOM_CODE] ?: BuildConfig.DEFAULT_ROOM_CODE
                ),
                ttsEnabled = prefs[Keys.TTS_ENABLED] ?: true,
                simulateHr = prefs[Keys.SIMULATE_HR] ?: false,
                wristImuEnabled = prefs[Keys.WRIST_IMU_ENABLED] ?: true,
            )
        }

    suspend fun setServerUrl(url: String) {
        val trimmed = url.trim()
        if (trimmed.isEmpty()) return
        context.watchSettingsDataStore.edit { prefs ->
            prefs[Keys.SERVER_URL] = trimmed
        }
    }

    suspend fun setRoomCode(roomCode: String) {
        val normalized = WatchProtocol.normalizeRoomCode(roomCode)
        context.watchSettingsDataStore.edit { prefs ->
            prefs[Keys.ROOM_CODE] = normalized
        }
    }

    suspend fun applyConnectionConfig(serverUrl: String?, roomCode: String?) {
        context.watchSettingsDataStore.edit { prefs ->
            serverUrl?.trim()?.takeIf { it.isNotEmpty() }?.let {
                prefs[Keys.SERVER_URL] = it
            }
            roomCode?.trim()?.takeIf { it.isNotEmpty() }?.let {
                prefs[Keys.ROOM_CODE] = WatchProtocol.normalizeRoomCode(it)
            }
        }
    }

    suspend fun setTtsEnabled(enabled: Boolean) {
        context.watchSettingsDataStore.edit { prefs ->
            prefs[Keys.TTS_ENABLED] = enabled
        }
    }

    suspend fun setSimulateHr(enabled: Boolean) {
        context.watchSettingsDataStore.edit { prefs ->
            prefs[Keys.SIMULATE_HR] = enabled
        }
    }

    suspend fun setWristImuEnabled(enabled: Boolean) {
        context.watchSettingsDataStore.edit { prefs ->
            prefs[Keys.WRIST_IMU_ENABLED] = enabled
        }
    }
}
