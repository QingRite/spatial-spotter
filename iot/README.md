# Spatial Spotter · Tier 3 Optional IoT Thermal Wake-Up Pod

A strictly optional, loosely coupled **TinyCircuits** hardware extension for **Spatial Spotter**. Mounted on the rack or bench facing the lifter, the pod monitors an **8×8 IR thermal field-of-view (AMG8833)** to wake `/record` hands-free when the athlete steps into position, and mirrors session status + coaching cues (`next_set_watch_cue.headline`) onto its **96×64 RGB OLED** (`TinyScreen+`).

> **Zero-Coupling Guarantee:** All code in this module lives strictly inside `iot/`. If the pod is unplugged, denied browser permission, out of BLE range, or opened in a browser without Web Serial / Web Bluetooth, `iotBridge.ts` fails gracefully with a non-blocking `"IoT unavailable"` callback so the Spatial Spotter dashboard continues uninterrupted with manual controls.

---

## Folder Structure

```text
iot/
├── pod/
│   ├── pod.ino              # TinyScreen+ (SAMD21) + AMG8833 + BLE UART firmware
│   └── UART.h               # STBLE (BlueNRG-MS) Nordic UART Service (<=20 B) helper tab
├── bridge/
│   ├── iotBridge.ts         # Zero-dependency Web Serial (115200) & Web Bluetooth bridge + mock sim
│   └── IoTMockPanel.tsx     # React 8×8 thermal heatmap, OLED mirror & mock thermal blob panel
├── demo.html                # Standalone zero-build Chrome test harness (hardware + mock mode)
└── README.md                # Hardware wiring, Arduino IDE setup & SessionContext integration
```

---

## 1. Exact Hardware Stack & Wiring

| Role | TinyCircuits Part | SKU | Key Interface Notes |
|---|---|---|---|
| **MCU + OLED Display** | TinyScreen+ (SAMD21, 96×64 16-bit RGB OLED) | `ASM2022` | Native `SerialUSB` @ `115200` baud; top of stack |
| **Bluetooth LE Radio** | BLE TinyShield (Nordic UART Service, ≤20 B MTU) | `ASD2116` | Stacks directly under TinyScreen+ via TinyShield bus |
| **Sensor Bus Adapter** | Wireling Adapter TinyShield | `ASD2022` | **MUST drive Digital Pin `4` `HIGH`** before `Wire.begin()` / `Wireling.begin()` to power the 3.3 V Wireling rail |
| **8×8 IR Thermal Sensor** | AMG8833 IR Thermal Array Wireling | `AST1045` | Plug 5-pin Wireling cable into **Wireling Port `1`** (`Wireling.selectPort(1)`) |

### Physical Stack & Cable Checklist
1. **TinyShield Stack Order (bottom → top):**
   - Bottom: `Wireling Adapter TinyShield (ASD2022)`
   - Middle: `BLE TinyShield (ASD2116)` *(optional if running USB-only with `#define ENABLE_BLE 0`)*
   - Top: `TinyScreen+ (ASM2022)` *(OLED facing the athlete)*
2. **Wireling Cable:** Connect the `AMG8833 (AST1045)` 5-pin cable firmly into **Port 1** on the `ASD2022` adapter (observe keyway notch — do not force at an angle).
3. **Power Pin Requirement:** `pod.ino` executes `pinMode(4, OUTPUT); digitalWrite(4, HIGH); delay(60);` **before** `Wire.begin()` and `Wireling.selectPort(1)`. Without Pin 4 pulled `HIGH`, the Wireling I²C bus has no power and `amg.begin()` will fail.

---

## 2. Arduino IDE Setup & Flashing

### Step A — Install Board Packages
1. Open **Arduino IDE** → **File → Preferences** (macOS: **Arduino IDE → Settings**).
2. Add the TinyCircuits Boards Manager URL to **Additional Boards Manager URLs**:
   ```text
   https://files.tinycircuits.com/ArduinoBoards/package_tinycircuits_index.json
   ```
3. Open **Tools → Board → Boards Manager…** and install **both**:
   - **`Arduino SAMD Boards (32-bits ARM Cortex-M0+)`** *(required base toolchain)*
   - **`TinyCircuits SAMD Boards`**
4. Select your target board:
   - **Tools → Board → TinyCircuits SAMD Boards → `TinyScreen+`**
   - **Tools → Port →** your `TinyScreen+` COM / `/dev/cu.usbmodem*` port

### Step B — Install Required Libraries
Open **Tools → Manage Libraries…** (or install ZIPs from TinyCircuits' GitHub) and ensure all 4 libraries are installed:

1. **`TinyScreen`** *(by TinyCircuits)* — 96×64 16-bit RGB OLED driver (`TinyScreenPlus`, `thinPixel7_10ptFontInfo`, `liberationSansNarrow_12ptFontInfo`)
2. **`Wireling`** *(by TinyCircuits)* — I²C multiplexer port selector (`Wireling.selectPort(1)`)
3. **`STBLE`** *(by TinyCircuits)* — BLE TinyShield (`ASD2116`) Nordic UART Service stack
   - *Note for older Rev 1/2 `ASD2116` shields (Nordic nRF8001 silicon):* `pod.ino` targets the exact `BLEsetup()` / `aci_loop()` / `lib_aci_send_data()` / `ble_rx_buffer` contract shared by both TinyCircuits' STBLE and nRF8001 examples; simply replace `iot/pod/UART.h` with TinyCircuits' nRF8001 `UART.h`.
   - *USB-only testing without a BLE TinyShield:* change `#define ENABLE_BLE 1` to `#define ENABLE_BLE 0` at the top of `iot/pod/pod.ino`.
4. **`Adafruit AMG88xx Library`** (`Adafruit_AMG88xx.h`) — drives the TinyCircuits AMG8833 Wireling (`AST1045`) on I²C `0x69` (with automatic `0x68` fallback in `pod.ino`).

### Step C — Upload Firmware
1. Open **`iot/pod/pod.ino`** in Arduino IDE (Arduino automatically loads `iot/pod/UART.h` as a second tab).
2. Click **Upload**.
3. *SAMD21 Bootloader Recovery Tip:* If the COM port disappears during upload, slide the TinyScreen+ power switch **OFF**, hold the **bottom-left button** next to the USB port, slide power **ON**, release the button, and select the bootloader COM port.

---

## 3. Wire Protocol Reference

### Outbound Telemetry (Pod → Browser)
- **USB (`SerialUSB` @ `115200` baud, ~8 Hz):** Newline-delimited JSON with 64 temperatures rounded to 1 decimal place:
  ```json
  {"pod":"spatial-spotter","sensor_ok":true,"presence":true,"max_c":33.4,"amb_c":26.1,"warm_px":11,"state":"READY","grid":[25.8,26.0,...]}
  ```
  - `amb_c`: 20th-percentile background temperature across the 64 pixels (resists MCU self-heating & room drift).
  - `max_c`: Peak pixel temperature across the 64 pixels.
  - `presence`: Hysteresis-filtered FOV presence — latches `true` when `max_c - amb_c >= 3.0°C` and `>= 3` warm pixels for 2 consecutive frames (~250 ms), and clears only after dropping below `2.2°C` / `< 2` warm pixels continuously for `2.5 s`.
- **BLE (`ASD2116` Nordic UART Service, on state change + 1 Hz heartbeat):** Strict **≤20-byte** ASCII frame:
  ```text
  P:1,M:33.4,A:26.1\n
  ```
  *(18 bytes — guaranteed never to exceed the 20-byte BLE ATT payload limit.)*
  - Service UUID: `6e400001-b5a3-f393-e0a9-e50e24dcca9e`
  - RX Characteristic (Browser → Pod, Write): `6e400002-b5a3-f393-e0a9-e50e24dcca9e`
  - TX Characteristic (Pod → Browser, Notify): `6e400003-b5a3-f393-e0a9-e50e24dcca9e`

### Inbound OLED Commands (Browser → Pod, over USB or ≤20-byte BLE Chunks)
| Command | Effect on `TinyScreen+` 96×64 OLED |
|---|---|
| `STATE:IDLE` | Slate header badge (`IDLE`) |
| `STATE:READY` | Lime-green `#B8FF00` header badge (`READY`) |
| `STATE:REC` | Red `#EF4444` header badge (`REC`) |
| `STATE:ANALYZE` | Amber `#F59E0B` header badge (`ANALYZE`) |
| `CUE:<headline>` | Renders high-contrast dark (`#090B0E`) + lime (`#B8FF00`) wrapped coaching text (e.g., `CUE:Ribs down`). Send `CUE:` (empty) to return to the live 8×8 mini thermal radar view. |

*Hardware side buttons on TinyScreen+:* Upper-right button toggles between **Cue View** and **8×8 Mini Thermal Radar**; lower-right button cycles OLED brightness.

---

## 4. Testing Steps (Serial Monitor & Chrome)

### A. Arduino Serial Monitor Smoke Test
1. Plug `TinyScreen+` into USB and open **Tools → Serial Monitor** at **`115200` baud** with **Newline (`\n`)** line ending.
2. Confirm JSON frames stream at ~8 Hz (`"sensor_ok":true`, 64-element `"grid"`).
3. Wave a warm hand 20–40 cm in front of the AMG8833 lens → confirm `"presence":true` latches and `max_c` climbs ≥3.0°C above `amb_c`.
4. Type `CUE:Ribs down` and press Enter → confirm the TinyScreen+ OLED immediately shows **`Ribs down`** in lime-green on dark background.
5. Type `STATE:REC` and press Enter → confirm the top OLED pill flips to red **`REC`**.

### B. Standalone Chrome Test Harness (`iot/demo.html`)
1. **Without hardware (Mock Thermal Blob):**
   - Open `iot/demo.html` directly in Chrome (or serve the repo root via `npx serve .` / `python -m http.server 8000` and open `http://localhost:8000/iot/demo.html`).
   - Click **Simulate Presence / Mock Thermal Blob** → verify the 8×8 thermal heatmap turns amber/lime, `FOV PRESENCE · WAKE` illuminates, the auto-wake banner triggers, and dragging across cells moves the simulated lifter blob.
   - Test `STATE:*` buttons and `CUE:Ribs down` → verify the pixel-accurate 96×64 OLED mirror updates in real time.
2. **With hardware over Web Serial / Web Bluetooth:**
   - **Important:** Close Arduino Serial Monitor first (Windows/macOS only allow one app per COM port), and open `iot/demo.html` over `http://localhost` or `https://` in **Google Chrome** or **Microsoft Edge**.
   - Click **Connect Web Serial (115200)** and select the `TinyScreen+` port, **or** click **Connect Web Bluetooth (BLE ≤20B)** and select **`SpotterPod`**.
   - Confirm live telemetry updates and outbound `STATE:*` / `CUE:*` commands render on the physical OLED.
3. **Graceful `"IoT unavailable"` Fallback Test:**
   - Click **Connect Web Serial** and press **Cancel** in the Chrome picker (or unplug the USB cable mid-stream, or open in Firefox/Safari).
   - Confirm the non-blocking `"IoT unavailable — continuing with manual dashboard controls."` banner appears with zero uncaught console errors.

---

## 5. Optional Integration Snippet (`SessionContext.tsx`)

When ready to wire `iot/bridge/iotBridge.ts` into the Spatial Spotter dashboard (`frontend/src/context/SessionContext.tsx`), keep the integration completely optional and non-blocking:

```tsx
// In frontend/src/context/SessionContext.tsx
import {
  SpatialSpotterIoTBridge,
  IoTPodState,
  IoTThermalFrame,
} from '../../../iot/bridge/iotBridge';

// Inside SessionProvider:
const iotBridgeRef = useRef<SpatialSpotterIoTBridge | null>(null);
const [latestThermalFrame, setLatestThermalFrame] = useState<IoTThermalFrame | null>(null);

const getIoTBridge = useCallback(() => {
  if (!iotBridgeRef.current) {
    iotBridgeRef.current = new SpatialSpotterIoTBridge({
      onConnect: ({ deviceName }) => {
        setIotConnected(true);
        pushToast(`IoT Thermal Pod connected (${deviceName}).`, 'info');
      },
      onFrame: (frame) => {
        setLatestThermalFrame(frame);
      },
      onPresenceWake: () => {
        // Auto-wake /record when lifter enters thermal FOV (skip if already recording/analyzing)
        if (
          location.pathname !== '/record' &&
          session?.capture_state === 'idle'
        ) {
          navigate('/record');
          pushToast('Lifter detected in thermal FOV — switched to /record.', 'info');
        }
      },
      onDisconnect: () => {
        setIotConnected(false);
      },
      onUnavailable: (message) => {
        setIotConnected(false);
        pushToast(`${message} — continuing with manual dashboard controls.`, 'warning');
      },
    });
  }
  return iotBridgeRef.current;
}, [location.pathname, navigate, pushToast, session?.capture_state]);

// Replace the placeholder connectIoTPod implementation:
const connectIoTPod = useCallback(async () => {
  const bridge = getIoTBridge();
  if (bridge.isConnected()) {
    await bridge.disconnect();
    return;
  }
  await bridge.connectAuto(); // Tries Web Serial (115200), falls back to Web Bluetooth, else "IoT unavailable"
}, [getIoTBridge]);

// Mirror Spatial Spotter capture_state -> TinyScreen+ OLED STATE:*
useEffect(() => {
  const bridge = iotBridgeRef.current;
  if (!bridge?.isConnected() || !session) return;

  const mapState: Record<string, IoTPodState> = {
    idle: session.all_phones_ready ? 'READY' : 'IDLE',
    countdown: 'READY',
    recording: 'REC',
    uploading: 'ANALYZE',
    analyzing: 'ANALYZE',
  };
  void bridge.sendState(mapState[session.capture_state] ?? 'IDLE');
}, [session?.capture_state, session?.all_phones_ready]);

// Mirror latest coaching watch cue -> TinyScreen+ OLED CUE:<headline>
useEffect(() => {
  const bridge = iotBridgeRef.current;
  if (!bridge?.isConnected() || !session) return;

  const latestSet = session.sets[String(selectedSetNumber)];
  const headline = latestSet?.analysis?.next_set_watch_cue?.headline;
  if (headline) {
    void bridge.sendCue(headline);
  }
}, [session?.sets, selectedSetNumber]);

// Clean up on unmount
useEffect(() => {
  return () => {
    void iotBridgeRef.current?.disconnect();
  };
}, []);
```

You can also mount `iot/bridge/IoTMockPanel.tsx` on `/pair` or `/record` (passing `bridge={getIoTBridge()}`) to display the live 8×8 thermal heatmap and hardware-free **Simulate Presence / Mock Thermal Blob** toggle during demos.
