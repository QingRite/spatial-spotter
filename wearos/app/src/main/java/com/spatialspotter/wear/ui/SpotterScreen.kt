package com.spatialspotter.wear.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.Replay
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.material.CircularProgressIndicator
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.Text
import com.spatialspotter.wear.SpotterUiState
import com.spatialspotter.wear.data.ConnectionState
import com.spatialspotter.wear.data.CuePriority
import com.spatialspotter.wear.data.WatchPhase
import com.spatialspotter.wear.ui.theme.GymColors

/**
 * Primary round Pixel Watch screen:
 * - Top: Live connection dot + Room Code + live Heart Rate (`♥ 142 BPM`)
 * - Center: Glanceable state (`READY`, `3-2-1 COUNTDOWN`, pulsing red `RECORDING`, `ANALYZING`, `NEXT-SET CUE`)
 * - Bottom: Current exercise/set target + verified CV rep count + quick Settings / TTS controls
 */
@Composable
fun SpotterScreen(
    state: SpotterUiState,
    onOpenSettings: () -> Unit,
    onToggleConnection: () -> Unit,
    onToggleTts: () -> Unit,
    onReplayCue: () -> Unit,
    onDismissCue: () -> Unit,
    onRequestBodySensorsPermission: () -> Unit,
) {
    val infiniteTransition = rememberInfiniteTransition(label = "watchPulse")
    val pulseAlpha by infiniteTransition.animateFloat(
        initialValue = 0.35f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 700, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "pulseAlpha",
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(GymColors.Background)
    ) {
        // Outer round watch bezel ring reflecting active phase
        WatchBezelRing(state = state, pulseAlpha = pulseAlpha)

        // Main 3-zone round watch column (Top / Center / Bottom)
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            // 1. TOP ZONE: Connection dot + Room Code + Live BPM
            TopTelemetryHeader(
                roomCode = state.roomCode,
                connectionState = state.connectionState,
                bpm = state.liveBpm,
                isSimulatedHr = state.simulateHr,
                pulseAlpha = pulseAlpha,
                onClick = onOpenSettings,
            )

            // 2. CENTER ZONE: Hero active state
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentAlignment = Alignment.Center,
            ) {
                when (state.phase) {
                    WatchPhase.READY -> ReadyCenter(
                        state = state,
                        onToggleConnection = onToggleConnection,
                        onOpenSettings = onOpenSettings,
                        onRequestPermission = onRequestBodySensorsPermission,
                    )

                    WatchPhase.COUNTDOWN -> CountdownCenter(
                        setNumber = state.currentSetNumber,
                        remaining = state.countdownRemaining,
                        showGo = state.showGoFlash,
                    )

                    WatchPhase.RECORDING -> RecordingCenter(
                        setNumber = state.currentSetNumber,
                        elapsedSec = state.recordingElapsedSec,
                        estimatedReps = state.estimatedReps,
                        wristImuEnabled = state.wristImuEnabled,
                        pulseAlpha = pulseAlpha,
                    )

                    WatchPhase.UPLOADING -> AnalyzingCenter(
                        title = "UPLOADING",
                        subtitle = "Uploading / Analyzing...",
                        accentColor = GymColors.Amber,
                    )

                    WatchPhase.ANALYZING -> AnalyzingCenter(
                        title = "ANALYZING",
                        subtitle = "Analyzing Set ${state.currentSetNumber}...",
                        accentColor = GymColors.Lime,
                    )

                    WatchPhase.CANCELLED -> CancelledCenter(
                        reason = state.cancelledReason ?: "Set cancelled",
                    )

                    WatchPhase.CUE -> CueCenter(
                        state = state,
                        onToggleTts = onToggleTts,
                        onReplayCue = onReplayCue,
                        onDismissCue = onDismissCue,
                    )
                }
            }

            // 3. BOTTOM ZONE: Exercise / Set Target + Verified Rep Count + Quick Action Icons
            BottomTargetFooter(
                state = state,
                onToggleTts = onToggleTts,
                onOpenSettings = onOpenSettings,
            )
        }
    }
}

@Composable
private fun WatchBezelRing(state: SpotterUiState, pulseAlpha: Float) {
    when (state.phase) {
        WatchPhase.COUNTDOWN -> {
            val total = state.countdownTotal.coerceAtLeast(1).toFloat()
            val sweep = if (state.showGoFlash) {
                360f
            } else {
                ((state.countdownRemaining.coerceAtLeast(0)) / total) * 360f
            }
            val color = if (state.showGoFlash || state.countdownRemaining == 1) {
                GymColors.Lime
            } else {
                GymColors.Amber
            }
            Canvas(modifier = Modifier.fillMaxSize()) {
                val strokeWidth = 5.dp.toPx()
                val inset = strokeWidth / 2f + 2.dp.toPx()
                val arcSize = Size(size.width - inset * 2, size.height - inset * 2)
                drawArc(
                    color = GymColors.Border,
                    startAngle = -90f,
                    sweepAngle = 360f,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = arcSize,
                    style = Stroke(width = strokeWidth),
                )
                drawArc(
                    color = color,
                    startAngle = -90f,
                    sweepAngle = sweep,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = arcSize,
                    style = Stroke(width = strokeWidth, cap = StrokeCap.Round),
                )
            }
        }

        WatchPhase.RECORDING -> {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val strokeWidth = 5.dp.toPx()
                val inset = strokeWidth / 2f + 2.dp.toPx()
                drawArc(
                    color = GymColors.Red.copy(alpha = pulseAlpha),
                    startAngle = 0f,
                    sweepAngle = 360f,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(size.width - inset * 2, size.height - inset * 2),
                    style = Stroke(width = strokeWidth),
                )
            }
        }

        WatchPhase.UPLOADING, WatchPhase.ANALYZING -> {
            val ringColor = if (state.phase == WatchPhase.UPLOADING) GymColors.Amber else GymColors.Lime
            CircularProgressIndicator(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(3.dp),
                indicatorColor = ringColor,
                trackColor = GymColors.Border,
                strokeWidth = 4.dp,
            )
        }

        WatchPhase.CUE -> {
            val priorityColor = when (state.activeCue?.priority) {
                CuePriority.CRITICAL -> GymColors.Red
                CuePriority.WARNING -> GymColors.Amber
                else -> GymColors.Lime
            }
            Canvas(modifier = Modifier.fillMaxSize()) {
                val strokeWidth = 4.dp.toPx()
                val inset = strokeWidth / 2f + 2.dp.toPx()
                drawArc(
                    color = priorityColor.copy(alpha = 0.85f),
                    startAngle = 0f,
                    sweepAngle = 360f,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(size.width - inset * 2, size.height - inset * 2),
                    style = Stroke(width = strokeWidth),
                )
            }
        }

        WatchPhase.CANCELLED -> {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val strokeWidth = 4.dp.toPx()
                val inset = strokeWidth / 2f + 2.dp.toPx()
                drawArc(
                    color = GymColors.Red.copy(alpha = 0.7f),
                    startAngle = 0f,
                    sweepAngle = 360f,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(size.width - inset * 2, size.height - inset * 2),
                    style = Stroke(width = strokeWidth),
                )
            }
        }

        WatchPhase.READY -> {
            val rimColor = when (state.connectionState) {
                ConnectionState.CONNECTED -> GymColors.Lime.copy(alpha = 0.25f)
                ConnectionState.CONNECTING,
                ConnectionState.RECONNECTING -> GymColors.Amber.copy(alpha = pulseAlpha * 0.4f)
                ConnectionState.DISCONNECTED -> GymColors.Border.copy(alpha = 0.5f)
            }
            Canvas(modifier = Modifier.fillMaxSize()) {
                val strokeWidth = 2.dp.toPx()
                val inset = strokeWidth / 2f + 2.dp.toPx()
                drawArc(
                    color = rimColor,
                    startAngle = 0f,
                    sweepAngle = 360f,
                    useCenter = false,
                    topLeft = Offset(inset, inset),
                    size = Size(size.width - inset * 2, size.height - inset * 2),
                    style = Stroke(width = strokeWidth),
                )
            }
        }
    }
}

@Composable
private fun TopTelemetryHeader(
    roomCode: String,
    connectionState: ConnectionState,
    bpm: Int?,
    isSimulatedHr: Boolean,
    pulseAlpha: Float,
    onClick: () -> Unit,
) {
    val dotColor = when (connectionState) {
        ConnectionState.CONNECTED -> GymColors.Lime
        ConnectionState.CONNECTING,
        ConnectionState.RECONNECTING -> GymColors.Amber.copy(alpha = pulseAlpha)
        ConnectionState.DISCONNECTED -> GymColors.Red
    }

    Row(
        modifier = Modifier
            .padding(top = 4.dp)
            .clip(RoundedCornerShape(50))
            .background(GymColors.Card)
            .border(1.dp, GymColors.Border, RoundedCornerShape(50))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Box(
            modifier = Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(dotColor)
        )
        Spacer(modifier = Modifier.width(5.dp))
        Text(
            text = roomCode,
            color = GymColors.TextPrimary,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
        )
        Spacer(modifier = Modifier.width(6.dp))
        Text(
            text = "·",
            color = GymColors.TextMuted,
            fontSize = 11.sp,
        )
        Spacer(modifier = Modifier.width(5.dp))
        Icon(
            imageVector = Icons.Rounded.Favorite,
            contentDescription = "Heart Rate",
            tint = if (bpm != null) GymColors.Red else GymColors.OfflineDot,
            modifier = Modifier.size(11.dp),
        )
        Spacer(modifier = Modifier.width(3.dp))
        Text(
            text = if (bpm != null) "$bpm" else "--",
            style = TextStyle(
                color = if (bpm != null) GymColors.TextPrimary else GymColors.TextMuted,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
                fontFeatureSettings = "tnum",
            ),
            maxLines = 1,
        )
        if (isSimulatedHr) {
            Spacer(modifier = Modifier.width(3.dp))
            Text(
                text = "SIM",
                color = GymColors.Amber,
                fontSize = 8.sp,
                fontWeight = FontWeight.Bold,
            )
        }
    }
}

@Composable
private fun ReadyCenter(
    state: SpotterUiState,
    onToggleConnection: () -> Unit,
    onOpenSettings: () -> Unit,
    onRequestPermission: () -> Unit,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        val statusLabel = when (state.connectionState) {
            ConnectionState.CONNECTED -> "READY"
            ConnectionState.CONNECTING -> "CONNECTING"
            ConnectionState.RECONNECTING -> "RECONNECTING"
            ConnectionState.DISCONNECTED -> "OFFLINE"
        }
        val statusColor = when (state.connectionState) {
            ConnectionState.CONNECTED -> GymColors.Lime
            ConnectionState.CONNECTING,
            ConnectionState.RECONNECTING -> GymColors.Amber
            ConnectionState.DISCONNECTED -> GymColors.TextMuted
        }

        Text(
            text = statusLabel,
            color = statusColor,
            fontSize = if (statusLabel.length > 8) 18.sp else 24.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 1.sp,
            textAlign = TextAlign.Center,
        )

        Spacer(modifier = Modifier.height(4.dp))

        when {
            state.connectionState == ConnectionState.DISCONNECTED -> {
                val isPlaceholder = state.serverUrl.contains("YOUR-HASH", ignoreCase = true)
                Text(
                    text = if (isPlaceholder) {
                        "Set Cloud Run URL"
                    } else {
                        state.lastError ?: "Tap to connect"
                    },
                    color = GymColors.TextMuted,
                    fontSize = 11.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(8.dp))
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(50))
                        .background(GymColors.Lime)
                        .clickable {
                            if (isPlaceholder) onOpenSettings() else onToggleConnection()
                        }
                        .padding(horizontal = 16.dp, vertical = 6.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (isPlaceholder) "SETUP" else "CONNECT",
                        color = GymColors.Background,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                }
            }

            state.connectionState == ConnectionState.CONNECTED -> {
                Text(
                    text = "Set ${state.currentSetNumber} · Standing by",
                    color = GymColors.TextSecondary,
                    fontSize = 12.sp,
                    maxLines = 1,
                )
                if (!state.simulateHr && !state.hasBodySensorsPermission && state.hasHeartRateHardware) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(GymColors.AmberContainer)
                            .border(1.dp, GymColors.Amber.copy(alpha = 0.6f), RoundedCornerShape(50))
                            .clickable(onClick = onRequestPermission)
                            .padding(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text(
                            text = "Enable HR Sensor",
                            color = GymColors.Amber,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            else -> {
                Text(
                    text = state.lastError ?: "Syncing with spotter...",
                    color = GymColors.TextMuted,
                    fontSize = 11.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

@Composable
private fun CountdownCenter(
    setNumber: Int,
    remaining: Int,
    showGo: Boolean,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = "SET $setNumber · GET READY",
            color = GymColors.TextMuted,
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 1.sp,
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = if (showGo) "GO!" else "$remaining",
            style = TextStyle(
                color = if (showGo) GymColors.Lime else GymColors.TextPrimary,
                fontSize = if (showGo) 48.sp else 64.sp,
                fontWeight = FontWeight.Black,
                fontFeatureSettings = "tnum",
            ),
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun RecordingCenter(
    setNumber: Int,
    elapsedSec: Int,
    estimatedReps: Int,
    wristImuEnabled: Boolean,
    pulseAlpha: Float,
) {
    val mins = elapsedSec / 60
    val secs = elapsedSec % 60
    val timerText = "%02d:%02d".format(mins, secs)

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
            modifier = Modifier
                .clip(RoundedCornerShape(50))
                .background(GymColors.RedContainer)
                .border(1.dp, GymColors.Red.copy(alpha = 0.65f), RoundedCornerShape(50))
                .padding(horizontal = 10.dp, vertical = 3.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(GymColors.Red.copy(alpha = pulseAlpha))
            )
            Spacer(modifier = Modifier.width(5.dp))
            Text(
                text = "RECORDING · S$setNumber",
                color = GymColors.Red,
                fontSize = 10.sp,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = 0.6.sp,
            )
        }

        Spacer(modifier = Modifier.height(6.dp))

        Text(
            text = timerText,
            style = TextStyle(
                color = GymColors.TextPrimary,
                fontSize = 34.sp,
                fontWeight = FontWeight.Black,
                fontFamily = FontFamily.Monospace,
                fontFeatureSettings = "tnum",
            ),
        )

        if (wristImuEnabled) {
            Spacer(modifier = Modifier.height(4.dp))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(50))
                    .background(GymColors.Card)
                    .border(1.dp, GymColors.Border, RoundedCornerShape(50))
                    .padding(horizontal = 10.dp, vertical = 3.dp),
            ) {
                Text(
                    text = if (estimatedReps > 0) "~$estimatedReps reps" else "Wrist IMU live",
                    color = if (estimatedReps > 0) GymColors.Lime else GymColors.TextMuted,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }
    }
}

@Composable
private fun AnalyzingCenter(
    title: String,
    subtitle: String,
    accentColor: Color,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = title,
            color = accentColor,
            fontSize = 15.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 1.sp,
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = subtitle,
            color = GymColors.TextSecondary,
            fontSize = 12.sp,
            textAlign = TextAlign.Center,
            maxLines = 2,
        )
    }
}

@Composable
private fun CancelledCenter(reason: String) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = Modifier.padding(horizontal = 6.dp),
    ) {
        Icon(
            imageVector = Icons.Rounded.Warning,
            contentDescription = "Cancelled",
            tint = GymColors.Red,
            modifier = Modifier.size(22.dp),
        )
        Spacer(modifier = Modifier.height(3.dp))
        Text(
            text = "SET CANCELLED",
            color = GymColors.Red,
            fontSize = 14.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 0.6.sp,
        )
        Spacer(modifier = Modifier.height(3.dp))
        Text(
            text = reason,
            color = GymColors.TextSecondary,
            fontSize = 10.sp,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun CueCenter(
    state: SpotterUiState,
    onToggleTts: () -> Unit,
    onReplayCue: () -> Unit,
    onDismissCue: () -> Unit,
) {
    val cue = state.activeCue ?: return
    val accent = when (cue.priority) {
        CuePriority.CRITICAL -> GymColors.Red
        CuePriority.WARNING -> GymColors.Amber
        CuePriority.INFO -> GymColors.Lime
    }
    val badgeBg = when (cue.priority) {
        CuePriority.CRITICAL -> GymColors.RedContainer
        CuePriority.WARNING -> GymColors.AmberContainer
        CuePriority.INFO -> GymColors.LimeContainer
    }
    val priorityLabel = when (cue.priority) {
        CuePriority.CRITICAL -> "CRITICAL"
        CuePriority.WARNING -> "CAUTION"
        CuePriority.INFO -> "NEXT SET"
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        // Priority + optional /100 score badge row
        Row(
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(50))
                    .background(badgeBg)
                    .border(1.dp, accent.copy(alpha = 0.65f), RoundedCornerShape(50))
                    .padding(horizontal = 7.dp, vertical = 2.dp),
            ) {
                Text(
                    text = priorityLabel,
                    color = accent,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.5.sp,
                )
            }

            state.overallScore?.let { score ->
                val scoreColor = when {
                    score >= 80 -> GymColors.Lime
                    score >= 60 -> GymColors.Amber
                    else -> GymColors.Red
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(50))
                        .background(GymColors.Card)
                        .border(1.dp, scoreColor.copy(alpha = 0.5f), RoundedCornerShape(50))
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = "$score/100",
                        style = TextStyle(
                            color = scoreColor,
                            fontSize = 9.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(5.dp))

        // Bold glanceable headline (<= 4 words)
        Text(
            text = cue.headline,
            color = accent,
            fontSize = 18.sp,
            fontWeight = FontWeight.Black,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            lineHeight = 20.sp,
        )

        if (cue.cueText.isNotBlank()) {
            Spacer(modifier = Modifier.height(3.dp))
            Text(
                text = cue.cueText,
                color = GymColors.TextPrimary,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                lineHeight = 14.sp,
            )
        }

        Spacer(modifier = Modifier.height(7.dp))

        // Compact one-tap audio + dismiss controls
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            MiniCircleIconButton(
                icon = Icons.Rounded.Replay,
                contentDescription = "Replay Cue Audio",
                tint = GymColors.TextSecondary,
                background = GymColors.Elevated,
                onClick = onReplayCue,
            )
            MiniCircleIconButton(
                icon = if (state.ttsEnabled) Icons.AutoMirrored.Rounded.VolumeUp else Icons.AutoMirrored.Rounded.VolumeOff,
                contentDescription = if (state.ttsEnabled) "Mute Audio" else "Unmute Audio",
                tint = if (state.ttsEnabled) GymColors.Lime else GymColors.TextMuted,
                background = GymColors.Elevated,
                onClick = onToggleTts,
            )
            MiniCircleIconButton(
                icon = Icons.Rounded.Check,
                contentDescription = "Acknowledge Cue",
                tint = GymColors.Background,
                background = accent,
                onClick = onDismissCue,
            )
        }
    }
}

@Composable
private fun BottomTargetFooter(
    state: SpotterUiState,
    onToggleTts: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val targetLine = buildTargetSummary(state)
    val showQuickControls = state.phase != WatchPhase.COUNTDOWN &&
        state.phase != WatchPhase.RECORDING &&
        state.phase != WatchPhase.CUE

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 2.dp),
    ) {
        Text(
            text = targetLine,
            color = GymColors.TextSecondary,
            fontSize = 10.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 10.dp),
        )

        if (state.verifiedRepCount != null && state.phase != WatchPhase.RECORDING) {
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = "CV VERIFIED: ${state.verifiedRepCount} REPS",
                style = TextStyle(
                    color = GymColors.Lime,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.ExtraBold,
                    fontFamily = FontFamily.Monospace,
                    fontFeatureSettings = "tnum",
                ),
                maxLines = 1,
            )
        }

        if (showQuickControls) {
            Spacer(modifier = Modifier.height(4.dp))
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MiniCircleIconButton(
                    icon = if (state.ttsEnabled) Icons.AutoMirrored.Rounded.VolumeUp else Icons.AutoMirrored.Rounded.VolumeOff,
                    contentDescription = "Toggle Voice Coaching",
                    tint = if (state.ttsEnabled) GymColors.Lime else GymColors.TextMuted,
                    background = GymColors.Card,
                    onClick = onToggleTts,
                )
                MiniCircleIconButton(
                    icon = Icons.Rounded.Settings,
                    contentDescription = "Connection Settings",
                    tint = GymColors.TextSecondary,
                    background = GymColors.Card,
                    onClick = onOpenSettings,
                )
            }
        }
    }
}

@Composable
private fun MiniCircleIconButton(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    contentDescription: String,
    tint: Color,
    background: Color,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(background)
            .border(1.dp, GymColors.Border, CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDescription,
            tint = tint,
            modifier = Modifier.size(15.dp),
        )
    }
}

private fun buildTargetSummary(state: SpotterUiState): String {
    val target = state.planTarget
    if (target == null) {
        return "Set ${state.currentSetNumber} · Spatial Spotter"
    }
    val shortEx = target.exercise
        .replace("Seated Dumbbell ", "", ignoreCase = true)
        .replace("Dumbbell ", "DB ", ignoreCase = true)
        .replace("Barbell ", "BB ", ignoreCase = true)
        .trim()
        .take(18)

    val parts = buildList {
        add("S${state.currentSetNumber}")
        if (shortEx.isNotEmpty()) add(shortEx)
        if (target.reps.isNotBlank()) add("${target.reps}r")
        if (target.weight.isNotBlank()) add(target.weight)
    }
    return parts.joinToString(" · ")
}
