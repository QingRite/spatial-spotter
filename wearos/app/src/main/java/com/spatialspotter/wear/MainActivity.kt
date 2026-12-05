package com.spatialspotter.wear

import android.Manifest
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import com.spatialspotter.wear.ui.SettingsScreen
import com.spatialspotter.wear.ui.SpotterScreen
import com.spatialspotter.wear.ui.theme.SpatialSpotterWearTheme

class MainActivity : ComponentActivity() {

    private val viewModel: SpotterViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleLaunchIntent(intent)

        setContent {
            SpatialSpotterWearTheme {
                SpatialSpotterWearApp(
                    viewModel = viewModel,
                    onKeepScreenOnChanged = { keepOn ->
                        if (keepOn) {
                            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        } else {
                            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        }
                    },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        viewModel.refreshPermissionState()
    }

    override fun onDestroy() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        super.onDestroy()
    }

    private fun handleLaunchIntent(intent: Intent?) {
        if (intent == null) return
        val serverUrl = intent.getStringExtra(EXTRA_SERVER_URL)
        val roomCode = intent.getStringExtra(EXTRA_ROOM_CODE)
        val simulateHr = if (intent.hasExtra(EXTRA_SIMULATE_HR)) {
            intent.getBooleanExtra(EXTRA_SIMULATE_HR, false)
        } else {
            null
        }
        viewModel.applyLaunchExtras(
            serverUrl = serverUrl,
            roomCode = roomCode,
            simulateHr = simulateHr,
        )
    }

    companion object {
        const val EXTRA_SERVER_URL = "server_url"
        const val EXTRA_ROOM_CODE = "room_code"
        const val EXTRA_SIMULATE_HR = "simulate_hr"
    }
}

private object Routes {
    const val SPOTTER = "spotter"
    const val SETTINGS = "settings"
}

@Composable
private fun SpatialSpotterWearApp(
    viewModel: SpotterViewModel,
    onKeepScreenOnChanged: (Boolean) -> Unit,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val navController = rememberSwipeDismissableNavController()

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        viewModel.onBodySensorsPermissionResult(granted)
    }

    // Request BODY_SENSORS cleanly on launch if hardware HR sensor exists and not already granted
    LaunchedEffect(Unit) {
        if (!uiState.hasBodySensorsPermission && uiState.hasHeartRateHardware) {
            permissionLauncher.launch(Manifest.permission.BODY_SENSORS)
        }
    }

    // Keep screen awake during countdown, recording, uploading/analyzing, and cue delivery
    LaunchedEffect(uiState.keepScreenOn) {
        onKeepScreenOnChanged(uiState.keepScreenOn)
    }

    SwipeDismissableNavHost(
        navController = navController,
        startDestination = Routes.SPOTTER,
    ) {
        composable(Routes.SPOTTER) {
            SpotterScreen(
                state = uiState,
                onOpenSettings = { navController.navigate(Routes.SETTINGS) },
                onToggleConnection = viewModel::toggleConnection,
                onToggleTts = viewModel::toggleTts,
                onReplayCue = viewModel::replayActiveCueAudio,
                onDismissCue = viewModel::dismissCueToReady,
                onRequestBodySensorsPermission = {
                    permissionLauncher.launch(Manifest.permission.BODY_SENSORS)
                },
            )
        }

        composable(Routes.SETTINGS) {
            SettingsScreen(
                state = uiState,
                onToggleConnection = viewModel::toggleConnection,
                onUpdateRoomCode = viewModel::updateRoomCode,
                onUpdateServerUrl = viewModel::updateServerUrl,
                onToggleTts = viewModel::setTtsEnabled,
                onToggleSimulateHr = viewModel::setSimulateHr,
                onToggleWristImu = viewModel::setWristImuEnabled,
                onRequestBodySensorsPermission = {
                    permissionLauncher.launch(Manifest.permission.BODY_SENSORS)
                },
                onTestCueAndHaptics = viewModel::runLocalCueSelfTest,
            )
        }
    }
}
