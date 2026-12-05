package com.spatialspotter.wear.ui

import android.app.RemoteInput
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.MeetingRoom
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Sensors
import androidx.compose.material.icons.rounded.Vibration
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.ListHeader
import androidx.wear.compose.material.PositionIndicator
import androidx.wear.compose.material.Scaffold
import androidx.wear.compose.material.Switch
import androidx.wear.compose.material.SwitchDefaults
import androidx.wear.compose.material.Text
import androidx.wear.compose.material.TimeText
import androidx.wear.compose.material.ToggleChip
import androidx.wear.compose.material.ToggleChipDefaults
import androidx.wear.input.RemoteInputIntentHelper
import com.spatialspotter.wear.SpotterUiState
import com.spatialspotter.wear.data.ConnectionState
import com.spatialspotter.wear.ui.theme.GymColors

private const val REMOTE_INPUT_ROOM_KEY = "room_code_input"
private const val REMOTE_INPUT_SERVER_KEY = "server_url_input"

/**
 * Scrollable Wear OS Connection & Settings Screen:
 * - Edit Room Code (default `RACK01`) and Server URL via native Wear OS RemoteInput (keyboard / voice / phone input)
 * - Connect / Disconnect button with live status dot
 * - TTS Audio toggle
 * - "Simulate HR (Emulator)" toggle
 * - Wrist-IMU live rep vibration toggle
 * - Body Sensors permission trigger & local haptics/TTS self-test
 */
@Composable
fun SettingsScreen(
    state: SpotterUiState,
    onToggleConnection: () -> Unit,
    onUpdateRoomCode: (String) -> Unit,
    onUpdateServerUrl: (String) -> Unit,
    onToggleTts: (Boolean) -> Unit,
    onToggleSimulateHr: (Boolean) -> Unit,
    onToggleWristImu: (Boolean) -> Unit,
    onRequestBodySensorsPermission: () -> Unit,
    onTestCueAndHaptics: () -> Unit,
) {
    val listState = rememberScalingLazyListState()

    val roomInputLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val text = result.data
            ?.let(RemoteInput::getResultsFromIntent)
            ?.getCharSequence(REMOTE_INPUT_ROOM_KEY)
            ?.toString()
        if (!text.isNullOrBlank()) {
            onUpdateRoomCode(text)
        }
    }

    val serverInputLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val text = result.data
            ?.let(RemoteInput::getResultsFromIntent)
            ?.getCharSequence(REMOTE_INPUT_SERVER_KEY)
            ?.toString()
        if (!text.isNullOrBlank()) {
            onUpdateServerUrl(text)
        }
    }

    val isActiveConnection = state.connectionState != ConnectionState.DISCONNECTED
    val statusDotColor = when (state.connectionState) {
        ConnectionState.CONNECTED -> GymColors.Lime
        ConnectionState.CONNECTING,
        ConnectionState.RECONNECTING -> GymColors.Amber
        ConnectionState.DISCONNECTED -> GymColors.Red
    }
    val statusText = when (state.connectionState) {
        ConnectionState.CONNECTED -> "Connected"
        ConnectionState.CONNECTING -> "Connecting..."
        ConnectionState.RECONNECTING -> "Reconnecting..."
        ConnectionState.DISCONNECTED -> "Disconnected"
    }

    Scaffold(
        timeText = { TimeText() },
        positionIndicator = { PositionIndicator(scalingLazyListState = listState) },
        modifier = Modifier.background(GymColors.Background),
    ) {
        ScalingLazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .background(GymColors.Background),
            state = listState,
            verticalArrangement = Arrangement.spacedBy(6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            item {
                ListHeader {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(statusDotColor)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = statusText.uppercase(),
                            color = GymColors.TextPrimary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.ExtraBold,
                            letterSpacing = 0.8.sp,
                        )
                    }
                }
            }

            if (!state.lastError.isNullOrBlank()) {
                item {
                    Text(
                        text = state.lastError,
                        color = GymColors.Amber,
                        fontSize = 10.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(horizontal = 14.dp),
                    )
                }
            }

            // Connect / Disconnect Primary Action
            item {
                Chip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    onClick = onToggleConnection,
                    colors = if (isActiveConnection) {
                        ChipDefaults.chipColors(
                            backgroundColor = GymColors.RedContainer,
                            contentColor = GymColors.Red,
                            iconColor = GymColors.Red,
                        )
                    } else {
                        ChipDefaults.chipColors(
                            backgroundColor = GymColors.Lime,
                            contentColor = GymColors.Background,
                            iconColor = GymColors.Background,
                        )
                    },
                    label = {
                        Text(
                            text = if (isActiveConnection) "Disconnect" else "Connect Watch",
                            fontWeight = FontWeight.ExtraBold,
                            maxLines = 1,
                        )
                    },
                    secondaryLabel = {
                        Text(
                            text = if (isActiveConnection) {
                                "Room ${state.roomCode}"
                            } else {
                                "Join /ws/${state.roomCode}/watch"
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    icon = {
                        Icon(
                            imageVector = if (isActiveConnection) Icons.Rounded.LinkOff else Icons.Rounded.Link,
                            contentDescription = null,
                        )
                    },
                )
            }

            // Room Code Editor
            item {
                Chip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    onClick = {
                        val remoteInput = RemoteInput.Builder(REMOTE_INPUT_ROOM_KEY)
                            .setLabel("Room Code (e.g. RACK01)")
                            .build()
                        val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
                        RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(remoteInput))
                        roomInputLauncher.launch(intent)
                    },
                    colors = ChipDefaults.chipColors(
                        backgroundColor = GymColors.Card,
                        contentColor = GymColors.TextPrimary,
                        secondaryContentColor = GymColors.Lime,
                        iconColor = GymColors.Lime,
                    ),
                    label = { Text("Room Code", fontWeight = FontWeight.SemiBold) },
                    secondaryLabel = {
                        Text(
                            text = state.roomCode,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.Bold,
                        )
                    },
                    icon = {
                        Icon(
                            imageVector = Icons.Rounded.MeetingRoom,
                            contentDescription = null,
                        )
                    },
                )
            }

            // Quick Room Code Presets
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
                ) {
                    listOf("RACK01", "RACK02", "GYM01").forEach { preset ->
                        val selected = state.roomCode == preset
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(50))
                                .background(if (selected) GymColors.LimeContainer else GymColors.Card)
                                .border(
                                    width = 1.dp,
                                    color = if (selected) GymColors.Lime else GymColors.Border,
                                    shape = RoundedCornerShape(50),
                                )
                                .clickable { onUpdateRoomCode(preset) }
                                .padding(horizontal = 9.dp, vertical = 5.dp),
                        ) {
                            Text(
                                text = preset,
                                color = if (selected) GymColors.Lime else GymColors.TextSecondary,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace,
                            )
                        }
                    }
                }
            }

            // Server URL Editor
            item {
                Chip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    onClick = {
                        val remoteInput = RemoteInput.Builder(REMOTE_INPUT_SERVER_KEY)
                            .setLabel("Cloud Run or ws:// host")
                            .build()
                        val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
                        RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(remoteInput))
                        serverInputLauncher.launch(intent)
                    },
                    colors = ChipDefaults.chipColors(
                        backgroundColor = GymColors.Card,
                        contentColor = GymColors.TextPrimary,
                        secondaryContentColor = GymColors.TextMuted,
                        iconColor = GymColors.TextSecondary,
                    ),
                    label = { Text("Server URL", fontWeight = FontWeight.SemiBold) },
                    secondaryLabel = {
                        Text(
                            text = state.serverUrl
                                .removePrefix("https://")
                                .removePrefix("wss://")
                                .removePrefix("http://")
                                .removePrefix("ws://"),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 10.sp,
                        )
                    },
                    icon = {
                        Icon(
                            imageVector = Icons.Rounded.Dns,
                            contentDescription = null,
                        )
                    },
                )
            }

            // One-tap Local Emulator Preset
            item {
                Chip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    onClick = { onUpdateServerUrl("ws://10.0.2.2:8080") },
                    colors = ChipDefaults.chipColors(
                        backgroundColor = GymColors.Elevated,
                        contentColor = GymColors.TextSecondary,
                        secondaryContentColor = GymColors.TextMuted,
                    ),
                    label = {
                        Text(
                            text = "Use Local Emulator",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    },
                    secondaryLabel = {
                        Text(
                            text = "ws://10.0.2.2:8080",
                            fontFamily = FontFamily.Monospace,
                            fontSize = 10.sp,
                        )
                    },
                )
            }

            // TTS Voice Coaching Toggle
            item {
                ToggleChip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    checked = state.ttsEnabled,
                    onCheckedChange = onToggleTts,
                    colors = spotterToggleColors(),
                    label = { Text("TTS Audio", fontWeight = FontWeight.SemiBold) },
                    secondaryLabel = {
                        Text(if (state.ttsEnabled) "Speaks cue aloud" else "Muted (haptics only)")
                    },
                    appIcon = {
                        Icon(
                            imageVector = if (state.ttsEnabled) Icons.AutoMirrored.Rounded.VolumeUp else Icons.AutoMirrored.Rounded.VolumeOff,
                            contentDescription = null,
                        )
                    },
                    toggleControl = {
                        Switch(
                            checked = state.ttsEnabled,
                            colors = spotterSwitchColors(),
                        )
                    },
                )
            }

            // Simulate HR (Emulator) Toggle
            item {
                ToggleChip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    checked = state.simulateHr,
                    onCheckedChange = onToggleSimulateHr,
                    colors = spotterToggleColors(),
                    label = {
                        Text(
                            text = "Simulate HR (Emulator)",
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 2,
                        )
                    },
                    secondaryLabel = {
                        Text(
                            if (state.simulateHr) {
                                "Streaming fake BPM"
                            } else {
                                "Using physical HR sensor"
                            }
                        )
                    },
                    appIcon = {
                        Icon(
                            imageVector = Icons.Rounded.Favorite,
                            contentDescription = null,
                            tint = if (state.simulateHr) GymColors.Amber else GymColors.Red,
                        )
                    },
                    toggleControl = {
                        Switch(
                            checked = state.simulateHr,
                            colors = spotterSwitchColors(),
                        )
                    },
                )
            }

            // Wrist-IMU Rep Vibration Toggle
            item {
                ToggleChip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    checked = state.wristImuEnabled,
                    onCheckedChange = onToggleWristImu,
                    colors = spotterToggleColors(),
                    label = { Text("Wrist-IMU Rep Ticks", fontWeight = FontWeight.SemiBold) },
                    secondaryLabel = {
                        Text(
                            if (state.wristImuEnabled) {
                                "Live ~rep buzz during REC"
                            } else {
                                "Disabled"
                            }
                        )
                    },
                    appIcon = {
                        Icon(
                            imageVector = Icons.Rounded.Vibration,
                            contentDescription = null,
                        )
                    },
                    toggleControl = {
                        Switch(
                            checked = state.wristImuEnabled,
                            colors = spotterSwitchColors(),
                        )
                    },
                )
            }

            // Body Sensors Permission Status
            item {
                Chip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    onClick = onRequestBodySensorsPermission,
                    colors = ChipDefaults.chipColors(
                        backgroundColor = GymColors.Card,
                        contentColor = GymColors.TextPrimary,
                        secondaryContentColor = if (state.hasBodySensorsPermission) {
                            GymColors.Lime
                        } else {
                            GymColors.Amber
                        },
                        iconColor = if (state.hasBodySensorsPermission) {
                            GymColors.Lime
                        } else {
                            GymColors.Amber
                        },
                    ),
                    label = { Text("Body Sensors", fontWeight = FontWeight.SemiBold) },
                    secondaryLabel = {
                        Text(
                            if (state.hasBodySensorsPermission) {
                                "Permission granted"
                            } else {
                                "Tap to grant HR access"
                            }
                        )
                    },
                    icon = {
                        Icon(
                            imageVector = Icons.Rounded.Sensors,
                            contentDescription = null,
                        )
                    },
                )
            }

            // Quick Local Haptics & TTS Verification
            item {
                Chip(
                    modifier = Modifier.fillMaxWidth(0.92f),
                    onClick = onTestCueAndHaptics,
                    colors = ChipDefaults.chipColors(
                        backgroundColor = GymColors.Elevated,
                        contentColor = GymColors.TextPrimary,
                        secondaryContentColor = GymColors.TextMuted,
                        iconColor = GymColors.Lime,
                    ),
                    label = { Text("Test Cue & Haptics", fontWeight = FontWeight.SemiBold) },
                    secondaryLabel = { Text("Verify watch buzz + TTS") },
                    icon = {
                        Icon(
                            imageVector = Icons.Rounded.NotificationsActive,
                            contentDescription = null,
                        )
                    },
                )
            }
        }
    }
}

@Composable
private fun spotterToggleColors() = ToggleChipDefaults.toggleChipColors(
    checkedStartBackgroundColor = GymColors.Card,
    checkedEndBackgroundColor = GymColors.Card,
    uncheckedStartBackgroundColor = GymColors.Card,
    uncheckedEndBackgroundColor = GymColors.Card,
    checkedContentColor = GymColors.TextPrimary,
    checkedSecondaryContentColor = GymColors.Lime,
    uncheckedContentColor = GymColors.TextPrimary,
    uncheckedSecondaryContentColor = GymColors.TextMuted,
)

@Composable
private fun spotterSwitchColors() = SwitchDefaults.colors(
    checkedThumbColor = GymColors.Background,
    checkedTrackColor = GymColors.Lime,
    uncheckedThumbColor = GymColors.TextMuted,
    uncheckedTrackColor = GymColors.Border,
)
