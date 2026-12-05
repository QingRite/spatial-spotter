# Spatial Spotter · Wear OS Companion App (Pixel Watch)

Optional, loosely coupled **Tier 2** Wear OS companion app (Kotlin + Jetpack Compose for Wear OS, `minSdk 30`, `targetSdk 34`) for **Spatial Spotter**.

It connects directly to the existing FastAPI backend over WebSocket (`/ws/<ROOM_CODE>/watch`) without any backend changes, streaming live heart rate (`WATCH_HR`) to the laptop dashboard top bar and delivering synchronized 3-2-1 countdowns, pulsing red recording states, optional wrist-IMU rep ticks, priority-scaled haptic cues, and spoken `TextToSpeech` coaching on the watch.

---

## Features & Backend WebSocket Contract

- **Endpoint:** `wss://<SERVER_HOST>/ws/<ROOM_CODE>/watch` (also supports `ws://` for local LAN / emulator testing).
- **Heartbeat:** Immediately answers backend `PING` (every 15s) with `{"type":"PONG","ts":...}` so connections never hit the 40s timeout.
- **Live Heart Rate:** Requests `BODY_SENSORS` permission at runtime, reads `Sensor.TYPE_HEART_RATE` throttled to ~1 Hz, and sends `{"type":"WATCH_HR","bpm":142}`. Includes a **"Simulate HR (Emulator)"** toggle in Settings for testing without physical HR hardware.
- **Full Set Lifecycle Sync:** Handles `STATE`, `START_COUNTDOWN`, `STOP_RECORDING`, `SET_CANCELLED`, `JOB_STARTED`, `WATCH_CUE`, and `JOB_COMPLETE`.
- **Priority-Scaled Haptics & TTS:**
  - `info`: single pulse
  - `warning`: double pulse
  - `critical`: urgent triple pulse
  - Speaks `cue.cue_text` aloud via Android `TextToSpeech` with one-tap mute/unmute and replay buttons.
- **Optional Wrist-IMU Live Rep Ticks:** Low-pass filtered vertical `Sensor.TYPE_LINEAR_ACCELERATION` peak detector gives subtle rep vibrations and `~N reps` during `RECORDING`, then strictly reconciles to the backend's authoritative CV `rep_count` when `WATCH_CUE` arrives.
- **Keep Screen Awake:** Automatically toggles `FLAG_KEEP_SCREEN_ON` during countdown, recording, uploading/analyzing, and cue delivery.

---

## 1. Build the APK

> **Prerequisites:** JDK 17+ (Android Studio bundled JBR works out of the box) and Android SDK Platform 34 (`compileSdk = 34`, `minSdk = 30`).

### Option A — Build from CLI (PowerShell / Terminal)

You can optionally bake your Cloud Run URL and Room Code into the debug build at compile time using `-PSPATIAL_SERVER_URL`:

```powershell
Set-Location wearos

# Build with your Cloud Run URL pre-filled (or omit -P flags to configure on-watch in Settings)
.\gradlew.bat assembleDebug -PSPATIAL_SERVER_URL="https://smart-rack-YOUR-HASH-as.a.run.app" -PSPATIAL_ROOM_CODE="RACK01"
```

The debug APK is written to:
`wearos\app\build\outputs\apk\debug\app-debug.apk`

Run unit tests (protocol parser + wrist-IMU rep detector):

```powershell
.\gradlew.bat testDebugUnitTest
```

### Option B — Open in Android Studio

1. Open **Android Studio** → **Open** → select the `wearos/` folder.
2. Wait for Gradle Sync to finish.
3. Choose a **Wear OS Round** emulator (e.g., *Wear OS Large Round API 34* / *Pixel Watch*) or your paired Pixel Watch, then click **Run ▶**.

---

## 2. Sideload onto a Physical Pixel Watch (Wi-Fi ADB Debugging)

Ensure your computer and Pixel Watch are on the **same Wi-Fi network**.

1. **Enable Developer Options on Pixel Watch:**
   - Open **Settings → System → About → Versions**.
   - Tap **Build number** 7 times until *"You are now a developer"* appears.
2. **Enable Wireless Debugging:**
   - Open **Settings → Developer options**.
   - Enable **ADB debugging** and **Wireless debugging** (or **Debug over Wi-Fi** on Wear OS 3/4).
   - Tap **Pair new device** to see the **IP:PAIR_PORT** and **6-digit pairing code** (Android 11+ / Wear OS 4+).
3. **Pair & Connect from your PC (`adb`):**
   ```powershell
   # Pair once (enter the 6-digit code shown on the watch)
   adb pair <WATCH_IP>:<PAIR_PORT>

   # Connect to the watch's Wireless Debugging IP:PORT (shown on the Wireless Debugging screen)
   adb connect <WATCH_IP>:<CONNECT_PORT>

   # Verify device is listed
   adb devices
   ```
4. **Install the APK:**
   ```powershell
   adb -s <WATCH_IP>:<CONNECT_PORT> install -r wearos\app\build\outputs\apk\debug\app-debug.apk
   ```
5. **Launch & Pre-Configure Cloud Run URL + Room Code in One Command (Optional):**
   Instead of typing a long Cloud Run URL on the watch keyboard, you can launch the app with Intent extras (which automatically save to DataStore and connect):
   ```powershell
   adb -s <WATCH_IP>:<CONNECT_PORT> shell am start -n com.spatialspotter.wear/.MainActivity `
     --es server_url "https://smart-rack-YOUR-HASH-as.a.run.app" `
     --es room_code "RACK01"
   ```
   *(Or open **Spatial Spotter** on the watch, tap the top status pill or gear icon to open **Settings**, and enter your Server URL & Room Code using the watch/phone keyboard.)*

---

## 3. Run in the Android Studio Wear OS Emulator

1. In Android Studio, open **Device Manager → Create Virtual Device → Wear OS → Wear OS Large Round** (or **Pixel Watch**), API **34** (Wear OS 4/5).
2. Boot the emulator and install/run `wearos`:
   ```powershell
   adb install -r wearos\app\build\outputs\apk\debug\app-debug.apk
   ```
3. Launch pre-configured for either **Cloud Run** or your **local FastAPI backend (`ws://10.0.2.2:8080`)**, with **Simulate HR** enabled:
   ```powershell
   # Against Cloud Run:
   adb shell am start -n com.spatialspotter.wear/.MainActivity `
     --es server_url "https://smart-rack-YOUR-HASH-as.a.run.app" `
     --es room_code "RACK01" `
     --ez simulate_hr true

   # Or against local uvicorn on port 8080:
   adb shell am start -n com.spatialspotter.wear/.MainActivity `
     --es server_url "ws://10.0.2.2:8080" `
     --es room_code "RACK01" `
     --ez simulate_hr true
   ```
   *(You can also toggle **Simulate HR (Emulator)** and tap **Use Local Emulator** directly inside the watch's **Settings** screen.)*

---

## 4. Verify End-to-End Live `BPM` + `WATCH_CUE` Against Cloud Run

1. Open the **Spatial Spotter Laptop Dashboard** (`https://smart-rack-YOUR-HASH-as.a.run.app`) and make sure the Room Code in the Top Bar is **`RACK01`**.
2. On the watch (Pixel Watch or Emulator):
   - Confirm the top pill shows a **green lime dot**, **`RACK01`**, and a live heart rate (**`♥ 104`** or real wrist BPM).
   - Look at the Laptop Dashboard Top Bar: the **Wear OS** pill automatically turns **emerald green** displaying **`♥ 104 BPM`** live!
3. **Test Countdown & Recording Sync:**
   - Click **Start Set** on `/record` (or `POST /api/session/RACK01/start`): the watch wakes its screen, ticks through **3 → 2 → 1 → GO!** with haptics, and enters the pulsing red **RECORDING** screen with live timer and wrist-IMU `~rep` ticks.
   - Click **Stop** within 3s to verify the **SET CANCELLED** double-tap error buzz, or stop after >4s to verify **UPLOADING**.
4. **Test Instant `WATCH_CUE` + `JOB_COMPLETE` (Golden Set 1):**
   - Click **Golden 1** in the Laptop Dashboard Top Bar (or run):
     ```powershell
     Invoke-RestMethod -Method Post "https://smart-rack-YOUR-HASH-as.a.run.app/api/demo/load?room=RACK01&set=1"
     ```
   - Watch transitions to **`Analyzing Set 1...`** with the lime circular spinner.
   - When analysis finishes, the watch receives **`WATCH_CUE`** + **`JOB_COMPLETE`**:
     - Displays the priority-colored **Cue Screen** (`CRITICAL` / `WARNING` / `INFO`), bold headline, coaching cue text, **`CV VERIFIED: 5 REPS`**, and the **`/100`** score badge.
     - Fires the priority-scaled haptic pattern (urgent triple pulse for Golden Set 1's critical fatigue cue).
     - Speaks the cue aloud via `TextToSpeech` (tap the speaker icon to mute/unmute or replay).
