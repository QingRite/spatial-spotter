package com.spatialspotter.wear.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.wear.compose.material.Colors
import androidx.wear.compose.material.MaterialTheme

object GymColors {
    val Background = Color(0xFF090B0E)
    val Card = Color(0xFF11151C)
    val Elevated = Color(0xFF181E29)
    val Border = Color(0xFF242D3D)

    val Lime = Color(0xFFB8FF00)
    val LimeDim = Color(0xFF8CC600)
    val LimeContainer = Color(0xFF1C2909)

    val Amber = Color(0xFFF59E0B)
    val AmberContainer = Color(0xFF2D1E06)

    val Red = Color(0xFFEF4444)
    val RedContainer = Color(0xFF2E0D10)

    val TextPrimary = Color(0xFFF8FAFC)
    val TextSecondary = Color(0xFFCBD5E1)
    val TextMuted = Color(0xFF94A3B8)
    val OfflineDot = Color(0xFF64748B)
}

private val SpatialSpotterWearColors = Colors(
    primary = GymColors.Lime,
    primaryVariant = GymColors.LimeDim,
    secondary = GymColors.Amber,
    secondaryVariant = GymColors.Amber,
    error = GymColors.Red,
    background = GymColors.Background,
    surface = GymColors.Card,
    onPrimary = Color(0xFF090B0E),
    onSecondary = Color(0xFF090B0E),
    onError = GymColors.TextPrimary,
    onBackground = GymColors.TextPrimary,
    onSurface = GymColors.TextPrimary,
    onSurfaceVariant = GymColors.TextMuted,
)

@Composable
fun SpatialSpotterWearTheme(
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colors = SpatialSpotterWearColors,
        content = content,
    )
}
