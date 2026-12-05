/*
 * Spatial Spotter — Tier 3 Optional IoT Thermal Wake-Up Pod Firmware
 *
 * Exact TinyCircuits Hardware Stack:
 *   - MCU + OLED:   TinyScreen+ (ASM2022, SAMD21, 96x64 16-bit OLED, SerialUSB @ 115200)
 *   - Bluetooth:    BLE TinyShield (ASD2116, Nordic UART Service, strict <=20-byte packets)
 *   - Sensor Bus:   Wireling Adapter TinyShield (ASD2022 — Pin 4 HIGH powers Wireling ports)
 *   - Thermal IR:   AMG8833 8x8 IR Thermal Array Wireling (AST1045, connected on Port 1)
 *
 * Dual Transport Telemetry:
 *   - USB (SerialUSB @ 115200): 8 Hz newline-delimited JSON with presence, max_c, amb_c,
 *     warm_px, state, and 64-element thermal grid rounded to 1 decimal place.
 *   - BLE (Nordic UART TX): <=20-byte compact ASCII on presence change or 1 Hz heartbeat:
 *     "P:1,M:33.4,A:26.1\n" (18 bytes).
 *
 * Inbound Commands (SerialUSB & BLE, <=20-byte BLE chunks supported):
 *   - STATE:IDLE | STATE:READY | STATE:REC | STATE:ANALYZE
 *   - CUE:<short_headline>  (e.g. "CUE:Ribs down"; empty "CUE:" clears cue back to radar)
 *
 * Strict Coupling Guarantee:
 *   This pod is 100% optional. Boot never blocks on SerialUSB so it runs over USB or BLE.
 */

#include <Arduino.h>
#include <SPI.h>
#include <Wire.h>
#include <Wireling.h>
#include <TinyScreen.h>
#include <Adafruit_AMG88xx.h>

// Set to 0 if testing USB-only without the BLE TinyShield stacked
#define ENABLE_BLE 1

// ---------------------------------------------------------------------------
// Hardware Pins & Bus Configuration
// ---------------------------------------------------------------------------
static const uint8_t WIRELING_POWER_PIN = 4;  // ASD2022 requires Pin 4 HIGH before I2C init
static const uint8_t AMG_WIRELING_PORT  = 1;  // AMG8833 AST1045 plugged into Wireling Port 1
static const uint32_t USB_BAUD_RATE     = 115200;

// ---------------------------------------------------------------------------
// Thermal Sampling & Presence Hysteresis Tuning
// ---------------------------------------------------------------------------
static const uint32_t SAMPLE_INTERVAL_MS    = 125;   // 8 Hz (within 5-10 Hz target)
static const uint32_t BLE_HEARTBEAT_MS      = 1000;  // 1 Hz BLE status heartbeat
static const uint32_t OLED_REFRESH_MS       = 250;   // 4 Hz OLED telemetry/radar refresh
static const uint32_t BLE_CMD_IDLE_FLUSH_MS = 80;    // Flush BLE command if sent without '\n'

static const float    PRESENCE_DELTA_ON_C     = 3.0f; // Trigger when max_c - amb_c >= 3.0 C
static const float    PRESENCE_DELTA_OFF_C    = 2.2f; // Release hysteresis below 2.2 C
static const uint8_t  PRESENCE_MIN_WARM_ON    = 3;    // At least 3 warm pixels in FOV to enter
static const uint8_t  PRESENCE_MIN_WARM_OFF   = 2;    // Drop below 2 warm pixels to exit
static const uint8_t  PRESENCE_CONFIRM_FRAMES = 2;    // 2 consecutive frames (~250 ms) debounce
static const uint32_t PRESENCE_COOLDOWN_MS    = 2500; // 2.5 s hold before clearing presence

// ---------------------------------------------------------------------------
// BLE Shared Globals (used by UART.h)
// ---------------------------------------------------------------------------
uint8_t ble_rx_buffer[21] = { 0 };
uint8_t ble_rx_buffer_len = 0;
uint8_t ble_connection_state = 0;

#if ENABLE_BLE
#include "UART.h"
#endif

// ---------------------------------------------------------------------------
// Hardware Instances
// ---------------------------------------------------------------------------
TinyScreen display = TinyScreen(TinyScreenPlus);
Adafruit_AMG88xx amg;

// ---------------------------------------------------------------------------
// 16-bit RGB565 Palette (Spatial Spotter Dark + #B8FF00 Lime)
// ---------------------------------------------------------------------------
static inline uint16_t rgb565(uint8_t r, uint8_t g, uint8_t b) {
  return (uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3));
}

static const uint16_t COL_BG         = rgb565(9, 11, 14);     // #090B0E
static const uint16_t COL_CARD       = rgb565(17, 21, 28);    // #11151C
static const uint16_t COL_BORDER     = rgb565(36, 45, 61);    // #242D3D
static const uint16_t COL_LIME       = rgb565(184, 255, 0);   // #B8FF00
static const uint16_t COL_LIME_DARK  = rgb565(22, 34, 8);     // Subtle lime badge bg
static const uint16_t COL_AMBER      = rgb565(245, 158, 11);  // #F59E0B
static const uint16_t COL_RED        = rgb565(239, 68, 68);   // #EF4444
static const uint16_t COL_SLATE      = rgb565(148, 163, 184); // #94A3B8
static const uint16_t COL_SLATE_DIM  = rgb565(71, 85, 105);   // #475569
static const uint16_t COL_WHITE      = rgb565(241, 245, 249); // #F1F5F9

// ---------------------------------------------------------------------------
// Pod Runtime State
// ---------------------------------------------------------------------------
enum PodState : uint8_t {
  POD_IDLE = 0,
  POD_READY,
  POD_REC,
  POD_ANALYZE
};

static bool     g_amgReady = false;
static bool     g_bleReady = false;
static PodState g_podState = POD_IDLE;

static float    g_pixels[AMG88xx_PIXEL_ARRAY_SIZE] = { 0 };
static float    g_ambC = 25.0f;
static float    g_maxC = 25.0f;
static uint8_t  g_warmPx = 0;
static bool     g_presence = false;
static uint8_t  g_confirmCount = 0;
static uint32_t g_lastWarmMs = 0;

static char     g_cueText[49] = "";
static bool     g_showCueScreen = false;
static bool     g_forceFullRedraw = true;
static uint8_t  g_brightnessIdx = 2;
static const uint8_t BRIGHTNESS_LEVELS[3] = { 5, 10, 15 };
static uint8_t  g_prevButtons = 0;

// Timing trackers
static uint32_t g_lastSampleMs = 0;
static uint32_t g_lastBleTxMs = 0;
static uint32_t g_lastOledMs = 0;

// Inbound command line buffers
static char     g_usbCmdBuf[64];
static uint8_t  g_usbCmdLen = 0;
static char     g_bleCmdBuf[64];
static uint8_t  g_bleCmdLen = 0;
static uint32_t g_bleLastRxMs = 0;

// Static JSON frame buffer (avoids dynamic heap fragmentation on SAMD21)
static char     g_jsonBuf[600];

// ---------------------------------------------------------------------------
// Utility: SAMD21-safe 1-decimal float formatting (newlib-nano omits %f)
// ---------------------------------------------------------------------------
static int formatTenths(char* dst, size_t dstSize, float val) {
  if (dstSize < 6) {
    if (dstSize > 0) dst[0] = '\0';
    return 0;
  }
  if (isnan(val) || isinf(val)) {
    val = 0.0f;
  }
  // Clamp to sensible AMG8833 physical range (-20.0 to 120.0 C)
  if (val < -20.0f) val = -20.0f;
  if (val > 120.0f) val = 120.0f;

  int32_t tenths = (int32_t)(val >= 0.0f ? (val * 10.0f + 0.5f) : (val * 10.0f - 0.5f));
  bool neg = tenths < 0;
  if (neg) tenths = -tenths;

  int32_t whole = tenths / 10;
  int32_t frac  = tenths % 10;

  if (neg) {
    return snprintf(dst, dstSize, "-%ld.%ld", (long)whole, (long)frac);
  }
  return snprintf(dst, dstSize, "%ld.%ld", (long)whole, (long)frac);
}

static const char* podStateName(PodState s) {
  switch (s) {
    case POD_READY:   return "READY";
    case POD_REC:     return "REC";
    case POD_ANALYZE: return "ANALYZE";
    case POD_IDLE:
    default:          return "IDLE";
  }
}

static uint16_t podStateColor(PodState s) {
  switch (s) {
    case POD_READY:   return COL_LIME;
    case POD_REC:     return COL_RED;
    case POD_ANALYZE: return COL_AMBER;
    case POD_IDLE:
    default:          return COL_SLATE;
  }
}

// Color ramp for miniature 8x8 thermal heatmap: cool dark -> slate -> amber -> lime/hot
static uint16_t thermalColor(float tempC, float ambC) {
  float delta = tempC - ambC;
  if (delta <= 0.5f) {
    return rgb565(12, 18, 34);     // Cool dark background
  }
  if (delta < 2.0f) {
    float t = (delta - 0.5f) / 1.5f;
    return rgb565((uint8_t)(12 + t * 48), (uint8_t)(18 + t * 52), (uint8_t)(34 + t * 76));
  }
  if (delta < 4.5f) {
    float t = (delta - 2.0f) / 2.5f;
    return rgb565((uint8_t)(60 + t * 185), (uint8_t)(70 + t * 88), (uint8_t)(110 - t * 99));
  }
  if (delta < 7.5f) {
    float t = (delta - 4.5f) / 3.0f;
    return rgb565((uint8_t)(245 - t * 61), (uint8_t)(158 + t * 97), (uint8_t)(11 - t * 11));
  }
  return rgb565(228, 255, 110);    // Peak body heat highlight
}

// ---------------------------------------------------------------------------
// Thermal Sampling & Presence Hysteresis
// ---------------------------------------------------------------------------
static bool sampleThermalArray(uint32_t nowMs) {
  if (!g_amgReady) {
    return false;
  }

  // Always route Wireling I2C mux to Port 1 before reading AMG8833
  Wireling.selectPort(AMG_WIRELING_PORT);
  amg.readPixels(g_pixels);

  // Insertion-sort a local copy of the 64 pixels to obtain exact 20th percentile & max
  float sorted[AMG88xx_PIXEL_ARRAY_SIZE];
  for (uint8_t i = 0; i < AMG88xx_PIXEL_ARRAY_SIZE; i++) {
    sorted[i] = g_pixels[i];
  }
  for (uint8_t i = 1; i < AMG88xx_PIXEL_ARRAY_SIZE; i++) {
    float key = sorted[i];
    int8_t j = (int8_t)i - 1;
    while (j >= 0 && sorted[j] > key) {
      sorted[j + 1] = sorted[j];
      j--;
    }
    sorted[j + 1] = key;
  }

  // Index 12 of 0..63 corresponds to the ~20th-percentile background temperature
  g_ambC = sorted[12];
  g_maxC = sorted[AMG88xx_PIXEL_ARRAY_SIZE - 1];

  float delta = g_maxC - g_ambC;
  uint8_t warmOn = 0;
  uint8_t warmOff = 0;
  for (uint8_t i = 0; i < AMG88xx_PIXEL_ARRAY_SIZE; i++) {
    float pxDelta = g_pixels[i] - g_ambC;
    if (pxDelta >= PRESENCE_DELTA_ON_C)  warmOn++;
    if (pxDelta >= PRESENCE_DELTA_OFF_C) warmOff++;
  }
  g_warmPx = warmOn;

  bool prevPresence = g_presence;
  if (!g_presence) {
    if (delta >= PRESENCE_DELTA_ON_C && warmOn >= PRESENCE_MIN_WARM_ON) {
      if (g_confirmCount < 255) g_confirmCount++;
      if (g_confirmCount >= PRESENCE_CONFIRM_FRAMES) {
        g_presence = true;
        g_lastWarmMs = nowMs;
      }
    } else {
      g_confirmCount = 0;
    }
  } else {
    if (delta >= PRESENCE_DELTA_OFF_C && warmOff >= PRESENCE_MIN_WARM_OFF) {
      g_lastWarmMs = nowMs;
    } else if ((uint32_t)(nowMs - g_lastWarmMs) >= PRESENCE_COOLDOWN_MS) {
      g_presence = false;
      g_confirmCount = 0;
    }
  }

  return (g_presence != prevPresence);
}

// ---------------------------------------------------------------------------
// Outbound Transport 1: SerialUSB @ 115200 (Newline-Delimited JSON)
// ---------------------------------------------------------------------------
static void emitUsbJsonFrame() {
  // Avoid blocking if no USB CDC host is currently listening
  if (!SerialUSB) {
    return;
  }

  char maxStr[10];
  char ambStr[10];
  formatTenths(maxStr, sizeof(maxStr), g_maxC);
  formatTenths(ambStr, sizeof(ambStr), g_ambC);

  int pos = snprintf(
    g_jsonBuf,
    sizeof(g_jsonBuf),
    "{\"pod\":\"spatial-spotter\",\"sensor_ok\":%s,\"presence\":%s,\"max_c\":%s,\"amb_c\":%s,\"warm_px\":%u,\"state\":\"%s\",\"grid\":[",
    g_amgReady ? "true" : "false",
    g_presence ? "true" : "false",
    maxStr,
    ambStr,
    (unsigned)g_warmPx,
    podStateName(g_podState)
  );

  if (pos < 0) return;

  for (uint8_t i = 0; i < AMG88xx_PIXEL_ARRAY_SIZE; i++) {
    char pxStr[10];
    formatTenths(pxStr, sizeof(pxStr), g_pixels[i]);
    int remaining = (int)sizeof(g_jsonBuf) - pos - 4;
    if (remaining <= 0) break;
    int written = snprintf(
      g_jsonBuf + pos,
      (size_t)remaining,
      (i == 0) ? "%s" : ",%s",
      pxStr
    );
    if (written > 0) pos += written;
  }

  if (pos + 3 < (int)sizeof(g_jsonBuf)) {
    g_jsonBuf[pos++] = ']';
    g_jsonBuf[pos++] = '}';
    g_jsonBuf[pos]   = '\0';
  }

  SerialUSB.println(g_jsonBuf);
}

// ---------------------------------------------------------------------------
// Outbound Transport 2: BLE TinyShield UART (Strict <=20-Byte ASCII Packet)
// ---------------------------------------------------------------------------
static void emitBleStatusPacket() {
#if ENABLE_BLE
  if (!g_bleReady || !ble_connection_state) {
    return;
  }

  char maxStr[10];
  char ambStr[10];
  formatTenths(maxStr, sizeof(maxStr), g_maxC);
  formatTenths(ambStr, sizeof(ambStr), g_ambC);

  // Format: "P:1,M:33.4,A:26.1\n" (typically 18 bytes, strictly capped at <=20 bytes)
  char pkt[24];
  int len = snprintf(
    pkt,
    sizeof(pkt),
    "P:%u,M:%s,A:%s\n",
    g_presence ? 1u : 0u,
    maxStr,
    ambStr
  );
  if (len <= 0) return;
  if (len > 20) {
    pkt[19] = '\n';
    len = 20;
  }

  lib_aci_send_data(PIPE_UART_OVER_BTLE_UART_TX_TX, (uint8_t*)pkt, (uint8_t)len);
#endif
}

// ---------------------------------------------------------------------------
// Inbound Command Parser (Shared by SerialUSB and BLE)
// ---------------------------------------------------------------------------
static bool startsWithIgnoreCase(const char* str, const char* prefix) {
  while (*prefix) {
    char a = *str++;
    char b = *prefix++;
    if (a >= 'a' && a <= 'z') a = (char)(a - 'a' + 'A');
    if (b >= 'a' && b <= 'z') b = (char)(b - 'a' + 'A');
    if (a != b) return false;
  }
  return true;
}

static bool equalsIgnoreCase(const char* a, const char* b) {
  while (*a && *b) {
    char ca = *a++;
    char cb = *b++;
    if (ca >= 'a' && ca <= 'z') ca = (char)(ca - 'a' + 'A');
    if (cb >= 'a' && cb <= 'z') cb = (char)(cb - 'a' + 'A');
    if (ca != cb) return false;
  }
  return (*a == '\0' && *b == '\0');
}

static void processInboundCommand(char* line) {
  // Trim leading whitespace
  while (*line == ' ' || *line == '\t' || *line == '\r' || *line == '\n') {
    line++;
  }
  // Trim trailing whitespace
  size_t len = strlen(line);
  while (len > 0 && (line[len - 1] == ' ' || line[len - 1] == '\t' ||
                     line[len - 1] == '\r' || line[len - 1] == '\n')) {
    line[--len] = '\0';
  }
  if (len == 0) return;

  if (startsWithIgnoreCase(line, "STATE:")) {
    const char* arg = line + 6;
    while (*arg == ' ') arg++;
    if (equalsIgnoreCase(arg, "IDLE")) {
      g_podState = POD_IDLE;
      g_forceFullRedraw = true;
    } else if (equalsIgnoreCase(arg, "READY")) {
      g_podState = POD_READY;
      g_forceFullRedraw = true;
    } else if (equalsIgnoreCase(arg, "REC")) {
      g_podState = POD_REC;
      g_forceFullRedraw = true;
    } else if (equalsIgnoreCase(arg, "ANALYZE")) {
      g_podState = POD_ANALYZE;
      g_forceFullRedraw = true;
    }
  } else if (startsWithIgnoreCase(line, "CUE:")) {
    const char* arg = line + 4;
    while (*arg == ' ') arg++;

    // Copy printable ASCII safely into g_cueText
    uint8_t outIdx = 0;
    while (*arg && outIdx < (sizeof(g_cueText) - 1)) {
      char c = *arg++;
      if (c >= 32 && c <= 126) {
        g_cueText[outIdx++] = c;
      }
    }
    g_cueText[outIdx] = '\0';
    g_showCueScreen = (outIdx > 0);
    g_forceFullRedraw = true;
  }
}

static void pollUsbCommands() {
  while (SerialUSB.available() > 0) {
    char c = (char)SerialUSB.read();
    if (c == '\n' || c == '\r') {
      if (g_usbCmdLen > 0) {
        g_usbCmdBuf[g_usbCmdLen] = '\0';
        processInboundCommand(g_usbCmdBuf);
        g_usbCmdLen = 0;
      }
    } else if (g_usbCmdLen < sizeof(g_usbCmdBuf) - 1) {
      g_usbCmdBuf[g_usbCmdLen++] = c;
    }
  }
}

static void pollBleCommands(uint32_t nowMs) {
#if ENABLE_BLE
  if (ble_rx_buffer_len > 0) {
    uint8_t rxLen = ble_rx_buffer_len;
    for (uint8_t i = 0; i < rxLen; i++) {
      char c = (char)ble_rx_buffer[i];
      if (c == '\n' || c == '\r' || c == '\0') {
        if (g_bleCmdLen > 0) {
          g_bleCmdBuf[g_bleCmdLen] = '\0';
          processInboundCommand(g_bleCmdBuf);
          g_bleCmdLen = 0;
        }
      } else if (g_bleCmdLen < sizeof(g_bleCmdBuf) - 1) {
        g_bleCmdBuf[g_bleCmdLen++] = c;
      }
    }
    ble_rx_buffer_len = 0;
    g_bleLastRxMs = nowMs;
  }

  // Flush non-newline-terminated single-packet BLE commands after brief idle window
  if (g_bleCmdLen > 0 && (uint32_t)(nowMs - g_bleLastRxMs) >= BLE_CMD_IDLE_FLUSH_MS) {
    g_bleCmdBuf[g_bleCmdLen] = '\0';
    processInboundCommand(g_bleCmdBuf);
    g_bleCmdLen = 0;
  }
#else
  (void)nowMs;
#endif
}

// ---------------------------------------------------------------------------
// TinyScreen+ 96x64 OLED Renderer (Dark #090B0E + Lime #B8FF00)
// ---------------------------------------------------------------------------
static void drawWordWrappedCue(const char* text, uint8_t x, uint8_t y, uint8_t maxWidth, uint8_t maxLines) {
  if (!text || !text[0]) return;

  // Choose bold narrow 12pt font for short punchy cues, or 10pt if longer
  bool useLargeFont = (strlen(text) <= 22);
  if (useLargeFont) {
    display.setFont(liberationSansNarrow_12ptFontInfo);
  } else {
    display.setFont(thinPixel7_10ptFontInfo);
  }
  uint8_t lineHeight = useLargeFont ? 14 : 11;
  display.fontColor(COL_LIME, COL_BG);

  char lineBuf[32];
  const char* p = text;
  uint8_t lineNum = 0;

  while (*p && lineNum < maxLines) {
    while (*p == ' ') p++;
    if (!*p) break;

    uint8_t curLen = 0;
    uint8_t lastSpacePos = 0;
    const char* lineStart = p;
    const char* scan = p;

    while (*scan && curLen < sizeof(lineBuf) - 1) {
      lineBuf[curLen] = *scan;
      lineBuf[curLen + 1] = '\0';
      if (*scan == ' ') {
        lastSpacePos = curLen;
      }
      if (display.getPrintWidth(lineBuf) > maxWidth) {
        if (lastSpacePos > 0) {
          curLen = lastSpacePos;
          scan = lineStart + lastSpacePos;
        } else if (curLen > 0) {
          // Break long word cleanly inside OLED width
        }
        break;
      }
      curLen++;
      scan++;
    }

    lineBuf[curLen] = '\0';
    display.setCursor(x, y + (uint8_t)(lineNum * lineHeight));
    display.print(lineBuf);

    p = scan;
    lineNum++;
  }
}

static void drawHeaderBar() {
  uint16_t stateCol = podStateColor(g_podState);

  // Header background strip (96x13)
  display.drawRect(0, 0, 96, 13, TSRectangleFilled, COL_CARD);
  display.drawLine(0, 13, 95, 13, COL_BORDER);

  // Left: State badge pill
  display.setFont(thinPixel7_10ptFontInfo);
  const char* st = podStateName(g_podState);
  uint8_t pillW = (uint8_t)(display.getPrintWidth((char*)st) + 6);
  if (pillW > 46) pillW = 46;
  display.drawRect(2, 1, pillW, 11, TSRectangleFilled, stateCol);
  display.fontColor(COL_BG, stateCol);
  display.setCursor(5, 2);
  display.print(st);

  // Middle: Presence indicator dot
  uint16_t dotCol = g_presence ? COL_LIME : COL_SLATE_DIM;
  display.drawRect(51, 4, 5, 5, TSRectangleFilled, dotCol);

  // Right: Live Peak Temp (e.g. "33.4C")
  char maxStr[10];
  char tempLabel[14];
  formatTenths(maxStr, sizeof(maxStr), g_maxC);
  snprintf(tempLabel, sizeof(tempLabel), "%sC", maxStr);
  int w = display.getPrintWidth(tempLabel);
  display.fontColor(g_presence ? COL_LIME : COL_WHITE, COL_CARD);
  display.setCursor(94 - w, 2);
  display.print(tempLabel);
}

static void drawCueScreen() {
  if (g_forceFullRedraw) {
    display.drawRect(0, 14, 96, 50, TSRectangleFilled, COL_BG);
    // Left lime accent stripe
    display.drawRect(0, 16, 3, 33, TSRectangleFilled, COL_LIME);
    // Render high-contrast lime coaching cue on dark background
    drawWordWrappedCue(g_cueText, 6, 18, 88, 3);
    // Footer divider
    display.drawLine(0, 51, 95, 51, COL_BORDER);
  }

  // Footer telemetry strip (refreshes cleanly without flickering cue text)
  display.drawRect(0, 52, 96, 12, TSRectangleFilled, COL_CARD);
  display.setFont(thinPixel7_10ptFontInfo);

  display.fontColor(g_presence ? COL_LIME : COL_SLATE, COL_CARD);
  display.setCursor(3, 53);
  display.print(g_presence ? "FOV:IN" : "FOV:--");

  char deltaStr[10];
  char deltaLbl[16];
  formatTenths(deltaStr, sizeof(deltaStr), g_maxC - g_ambC);
  snprintf(deltaLbl, sizeof(deltaLbl), "dT:%s", deltaStr);
  display.fontColor(COL_AMBER, COL_CARD);
  display.setCursor(36, 53);
  display.print(deltaLbl);

  const char* linkTag = ble_connection_state ? "BLE" : (SerialUSB ? "USB" : "ADV");
  uint16_t linkCol = ble_connection_state ? COL_LIME : (SerialUSB ? COL_WHITE : COL_SLATE_DIM);
  int lw = display.getPrintWidth((char*)linkTag);
  display.fontColor(linkCol, COL_CARD);
  display.setCursor(94 - lw, 53);
  display.print(linkTag);
}

static void drawThermalRadarScreen() {
  if (g_forceFullRedraw) {
    display.drawRect(0, 14, 96, 50, TSRectangleFilled, COL_BG);
    // 8x8 heatmap frame border (24x24 thermal pixels inside 26x26 border)
    display.drawRect(2, 16, 26, 26, TSRectangleNoFill, COL_BORDER);
    // Bottom cue/brand banner divider
    display.drawLine(0, 48, 95, 48, COL_BORDER);
  }

  // Draw live 8x8 thermal heatmap (3x3 OLED pixels per IR cell)
  if (g_amgReady) {
    for (uint8_t row = 0; row < 8; row++) {
      for (uint8_t col = 0; col < 8; col++) {
        float px = g_pixels[row * 8 + col];
        uint16_t c = thermalColor(px, g_ambC);
        display.drawRect(
          (uint8_t)(3 + col * 3),
          (uint8_t)(17 + row * 3),
          3,
          3,
          TSRectangleFilled,
          c
        );
      }
    }
  } else {
    display.drawRect(3, 17, 24, 24, TSRectangleFilled, COL_CARD);
    display.setFont(thinPixel7_10ptFontInfo);
    display.fontColor(COL_RED, COL_CARD);
    display.setCursor(7, 25);
    display.print("ERR");
  }

  // Right-side telemetry panel (x=32..95, y=16..46)
  display.drawRect(32, 16, 64, 30, TSRectangleFilled, COL_BG);
  display.setFont(thinPixel7_10ptFontInfo);

  display.fontColor(g_presence ? COL_LIME : COL_SLATE, COL_BG);
  display.setCursor(33, 16);
  display.print(g_presence ? "FOV: ACTIVE" : "FOV: CLEAR");

  char ambStr[10];
  char buf[20];
  formatTenths(ambStr, sizeof(ambStr), g_ambC);
  snprintf(buf, sizeof(buf), "AMB %sC", ambStr);
  display.fontColor(COL_SLATE, COL_BG);
  display.setCursor(33, 26);
  display.print(buf);

  const char* linkTag = ble_connection_state ? "BLE" : (SerialUSB ? "USB" : "ADV");
  snprintf(buf, sizeof(buf), "PX:%u  %s", (unsigned)g_warmPx, linkTag);
  display.fontColor(g_warmPx >= PRESENCE_MIN_WARM_ON ? COL_AMBER : COL_SLATE_DIM, COL_BG);
  display.setCursor(33, 36);
  display.print(buf);

  // Bottom banner: show active cue snippet if set, else sensor/brand prompt
  display.drawRect(0, 49, 96, 15, TSRectangleFilled, g_cueText[0] ? COL_LIME_DARK : COL_CARD);
  display.setCursor(3, 52);
  if (!g_amgReady) {
    display.fontColor(COL_RED, COL_CARD);
    display.print("AMG8833 P1 ERR");
  } else if (g_cueText[0]) {
    display.fontColor(COL_LIME, COL_LIME_DARK);
    char shortCue[19];
    strncpy(shortCue, g_cueText, 18);
    shortCue[18] = '\0';
    display.print(shortCue);
  } else {
    display.fontColor(COL_LIME, COL_CARD);
    display.print("SPATIAL SPOTTER");
  }
}

static void renderOled() {
  drawHeaderBar();
  if (g_showCueScreen && g_cueText[0] != '\0') {
    drawCueScreen();
  } else {
    drawThermalRadarScreen();
  }
  g_forceFullRedraw = false;
}

// Physical TinyScreen+ side buttons:
//   Upper-Right toggles Cue vs Radar view (when a cue exists)
//   Lower-Right cycles OLED brightness
static void pollTinyScreenButtons() {
  uint8_t cur = display.getButtons();
  uint8_t pressed = cur & (uint8_t)(~g_prevButtons);
  g_prevButtons = cur;

  if (pressed & TSButtonUpperRight) {
    if (g_cueText[0] != '\0') {
      g_showCueScreen = !g_showCueScreen;
      g_forceFullRedraw = true;
    }
  }
  if (pressed & TSButtonLowerRight) {
    g_brightnessIdx = (uint8_t)((g_brightnessIdx + 1) % 3);
    display.setBrightness(BRIGHTNESS_LEVELS[g_brightnessIdx]);
  }
}

// ---------------------------------------------------------------------------
// Arduino setup() & loop()
// ---------------------------------------------------------------------------
void setup() {
  // 1. Native USB CDC (115200 baud) — intentionally non-blocking for BLE/battery boot
  SerialUSB.begin(USB_BAUD_RATE);

  // 2. Wireling Adapter (ASD2022): MUST pull Pin 4 HIGH to power Wireling ports before I2C init
  pinMode(WIRELING_POWER_PIN, OUTPUT);
  digitalWrite(WIRELING_POWER_PIN, HIGH);
  delay(60);

  // 3. Initialize I2C and Wireling multiplexer, then route to Port 1 (AMG8833)
  Wire.begin();
  Wireling.begin();
  Wireling.selectPort(AMG_WIRELING_PORT);

  // 4. Initialize TinyScreen+ 96x64 16-bit RGB OLED
  display.begin();
  display.setBitDepth(TSBitDepth16);
  display.setColorMode(TSColorModeRGB);
  display.setBrightness(BRIGHTNESS_LEVELS[g_brightnessIdx]);
  display.clearScreen();

  // Brief high-contrast splash screen
  display.drawRect(0, 0, 96, 64, TSRectangleFilled, COL_BG);
  display.drawRect(0, 0, 96, 3, TSRectangleFilled, COL_LIME);
  display.setFont(liberationSansNarrow_12ptFontInfo);
  display.fontColor(COL_LIME, COL_BG);
  display.setCursor(8, 16);
  display.print("SPOTTER POD");
  display.setFont(thinPixel7_10ptFontInfo);
  display.fontColor(COL_SLATE, COL_BG);
  display.setCursor(10, 36);
  display.print("AMG8833 P1 INIT");

  // 5. Initialize AMG8833 8x8 IR Thermal Array on Wireling Port 1
  Wireling.selectPort(AMG_WIRELING_PORT);
  g_amgReady = amg.begin();
  if (!g_amgReady) {
    // Fallback to alternate I2C address 0x68 if board address jumper is bridged
    g_amgReady = amg.begin(0x68);
  }
  delay(100); // AMG8833 datasheet stabilization time

  // 6. Initialize BLE TinyShield (ASD2116, Nordic UART Service, <=20-byte packets)
#if ENABLE_BLE
  g_bleReady = (BLEsetup() == 0);
#endif

  g_podState = POD_READY;
  g_forceFullRedraw = true;
  renderOled();
}

void loop() {
  uint32_t nowMs = millis();

  // Keep BLE ACI/HCI event loop responsive every iteration
#if ENABLE_BLE
  if (g_bleReady) {
    aci_loop();
  }
#endif

  // Process inbound OLED commands from both SerialUSB and BLE
  pollUsbCommands();
  pollBleCommands(nowMs);
  pollTinyScreenButtons();

  // 8 Hz AMG8833 sampling & USB JSON telemetry
  if ((uint32_t)(nowMs - g_lastSampleMs) >= SAMPLE_INTERVAL_MS) {
    g_lastSampleMs = nowMs;
    bool presenceChanged = sampleThermalArray(nowMs);

    // Emit full 64-pixel JSON frame over SerialUSB @ 115200
    emitUsbJsonFrame();

    // Emit compact <=20-byte BLE status immediately on presence edge or 1 Hz heartbeat
    if (presenceChanged || (uint32_t)(nowMs - g_lastBleTxMs) >= BLE_HEARTBEAT_MS) {
      g_lastBleTxMs = nowMs;
      emitBleStatusPacket();
    }
  }

  // Refresh TinyScreen+ 96x64 OLED
  if (g_forceFullRedraw || (uint32_t)(nowMs - g_lastOledMs) >= OLED_REFRESH_MS) {
    g_lastOledMs = nowMs;
    renderOled();
  }
}
