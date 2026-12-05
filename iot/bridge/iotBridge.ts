/**
 * Spatial Spotter — Tier 3 Optional IoT Thermal Wake-Up Pod Bridge
 *
 * Strictly optional, zero-backend-dependency browser transport supporting:
 *   1. Chrome Web Serial API (115200 baud, full 8x8 AMG8833 JSON frames)
 *   2. Chrome Web Bluetooth API (Nordic UART Service / TinyShield BLE, <=20-byte chunks)
 *   3. Built-in 8x8 Mock Thermal Blob generator for hardware-free testing
 *
 * Non-Blocking Coupling Contract:
 *   If Web Serial / Web Bluetooth is unsupported, permission is denied/cancelled,
 *   or the pod unplugs mid-session, all methods resolve cleanly without throwing
 *   unhandled rejections and invoke `onUnavailable("IoT unavailable", detail)`.
 */

export const IOT_UNAVAILABLE_MESSAGE = 'IoT unavailable' as const;
export const IOT_SERIAL_BAUD_RATE = 115200;
export const BLE_MAX_CHUNK_BYTES = 20;

// Nordic UART Service (NUS) UUIDs used by TinyCircuits BLE TinyShield (ASD2116 / STBLE & nRF8001)
export const NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_RX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // Central -> Pod (Write)
export const NUS_TX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // Pod -> Central (Notify)

export type IoTTransport = 'serial' | 'bluetooth' | 'mock';
export type IoTPodState = 'IDLE' | 'READY' | 'REC' | 'ANALYZE';

export interface IoTThermalFrame {
  presence: boolean;
  max_c: number;
  amb_c: number;
  /** 64 temperatures (8x8 row-major in °C) over USB/Mock, or null on compact BLE packets. */
  grid: number[] | null;
  warm_px: number;
  state?: IoTPodState;
  sensor_ok?: boolean;
  transport: IoTTransport;
  timestampMs: number;
  raw?: string;
}

export interface IoTConnectionInfo {
  transport: IoTTransport;
  deviceName: string;
}

export interface IoTBridgeCallbacks {
  onFrame?: (frame: IoTThermalFrame) => void;
  onPresenceWake?: (frame: IoTThermalFrame) => void;
  onConnect?: (info: IoTConnectionInfo) => void;
  onDisconnect?: (reason: string) => void;
  onUnavailable?: (message: string, detail?: string) => void;
}

export interface IoTBridgeOptions {
  /** Minimum ms between consecutive `onPresenceWake` events (default: 3000 ms). */
  wakeCooldownMs?: number;
  /** Inter-chunk pacing delay in ms for <=20-byte BLE writes (default: 25 ms). */
  bleChunkDelayMs?: number;
  /** Default sampling interval in ms when running mock mode (default: 150 ms). */
  mockIntervalMs?: number;
}

export interface IoTBrowserCapabilities {
  serial: boolean;
  bluetooth: boolean;
  secureContext: boolean;
}

export interface MockBlobOptions {
  presenceActive: boolean;
  /** Center X in 0..7 grid coordinates (default: 3.5). */
  centerX?: number;
  /** Center Y in 0..7 grid coordinates (default: 3.5). */
  centerY?: number;
  /** Base room ambient temp in °C (default: 25.8). */
  ambientC?: number;
  /** Peak delta above ambient when presenceActive is true (default: 7.8 °C). */
  peakDeltaC?: number;
  /** Animation phase in radians for subtle lifelike breathing/sway. */
  phase?: number;
  /** Optional current OLED state echoed in frame. */
  state?: IoTPodState;
}

// ---------------------------------------------------------------------------
// Minimal Structural Web Serial / Web Bluetooth Types (No External @types Needed)
// ---------------------------------------------------------------------------
interface WebSerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  addEventListener?(type: string, listener: EventListener): void;
  removeEventListener?(type: string, listener: EventListener): void;
}

interface WebSerialNavigatorLike {
  requestPort(options?: { filters?: Array<{ usbVendorId?: number; usbProductId?: number }> }): Promise<WebSerialPortLike>;
}

interface BluetoothCharacteristicLike {
  startNotifications(): Promise<BluetoothCharacteristicLike>;
  stopNotifications?(): Promise<BluetoothCharacteristicLike>;
  writeValue?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  value?: DataView | null;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

interface BluetoothServiceLike {
  getCharacteristic(uuid: string): Promise<BluetoothCharacteristicLike>;
}

interface BluetoothGattServerLike {
  connected: boolean;
  connect(): Promise<BluetoothGattServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<BluetoothServiceLike>;
}

interface BluetoothDeviceLike {
  name?: string;
  gatt?: BluetoothGattServerLike;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

interface WebBluetoothNavigatorLike {
  requestDevice(options: {
    filters?: Array<{ services?: string[]; namePrefix?: string }>;
    optionalServices?: string[];
    acceptAllDevices?: boolean;
  }): Promise<BluetoothDeviceLike>;
}

interface ExtendedNavigator {
  serial?: WebSerialNavigatorLike;
  bluetooth?: WebBluetoothNavigatorLike;
}

// ---------------------------------------------------------------------------
// Pure Helpers (Protocol Parsing, BLE <=20-Byte Chunking, Color Mapping, Mock)
// ---------------------------------------------------------------------------

export function getIoTBrowserCapabilities(): IoTBrowserCapabilities {
  const nav = (typeof navigator !== 'undefined' ? (navigator as unknown as ExtendedNavigator) : {}) || {};
  const secureContext = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true;
  return {
    serial: typeof nav.serial?.requestPort === 'function',
    bluetooth: typeof nav.bluetooth?.requestDevice === 'function',
    secureContext,
  };
}

/**
 * Sanitizes a coaching headline for 7-bit printable ASCII rendering on the TinyScreen+ OLED.
 */
export function sanitizeCueHeadline(headline: string, maxLen = 40): string {
  const cleaned = String(headline ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, Math.max(0, maxLen));
}

/**
 * Splits a UTF-8/ASCII payload into chunks strictly <= `maxBytes` (default 20 bytes for BLE ATT MTU).
 */
export function chunkBlePayload(
  payload: string,
  maxBytes = BLE_MAX_CHUNK_BYTES
): Uint8Array<ArrayBuffer>[] {
  const safeLimit = Math.max(1, Math.min(BLE_MAX_CHUNK_BYTES, Math.floor(maxBytes)));
  const encoded = new TextEncoder().encode(payload);
  if (encoded.length === 0) return [];
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 0; offset < encoded.length; offset += safeLimit) {
    const slice = encoded.subarray(offset, offset + safeLimit);
    const copy = new Uint8Array(new ArrayBuffer(slice.length));
    copy.set(slice);
    chunks.push(copy);
  }
  return chunks;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function normalizePodState(value: unknown): IoTPodState | undefined {
  if (typeof value !== 'string') return undefined;
  const upper = value.trim().toUpperCase();
  if (upper === 'IDLE' || upper === 'READY' || upper === 'REC' || upper === 'ANALYZE') {
    return upper;
  }
  return undefined;
}

/**
 * Parses either:
 *   - SerialUSB JSON frames: `{"presence":true,"max_c":33.4,"amb_c":26.1,"grid":[...]}`
 *   - Compact BLE ASCII frames: `P:1,M:33.4,A:26.1`
 */
export function parseThermalLine(
  rawLine: string,
  transport: IoTTransport,
  nowMs = Date.now()
): IoTThermalFrame | null {
  const line = rawLine.trim();
  if (!line) return null;

  // 1. JSON frame path (SerialUSB @ 115200 or JSON-capable stream)
  if (line.startsWith('{') && line.endsWith('}')) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const hasPresence = typeof obj.presence === 'boolean' || typeof obj.presence === 'number';
      const hasGrid = Array.isArray(obj.grid) && obj.grid.length === 64;
      const hasTemps = typeof obj.max_c === 'number' || typeof obj.amb_c === 'number';
      if (!hasPresence && !hasGrid && !hasTemps) {
        return null;
      }

      let grid: number[] | null = null;
      if (hasGrid) {
        const parsedGrid = (obj.grid as unknown[]).map((v) => Number(v));
        if (parsedGrid.every((n) => Number.isFinite(n))) {
          grid = parsedGrid.map(round1);
        }
      }

      let ambC = typeof obj.amb_c === 'number' && Number.isFinite(obj.amb_c) ? obj.amb_c : NaN;
      let maxC = typeof obj.max_c === 'number' && Number.isFinite(obj.max_c) ? obj.max_c : NaN;

      if (grid && (!Number.isFinite(ambC) || !Number.isFinite(maxC))) {
        const sorted = [...grid].sort((a, b) => a - b);
        if (!Number.isFinite(ambC)) ambC = sorted[12];
        if (!Number.isFinite(maxC)) maxC = sorted[63];
      }
      if (!Number.isFinite(ambC)) ambC = 25.0;
      if (!Number.isFinite(maxC)) maxC = ambC;

      let warmPx =
        typeof obj.warm_px === 'number' && Number.isFinite(obj.warm_px)
          ? Math.max(0, Math.round(obj.warm_px))
          : 0;
      if (!obj.warm_px && grid) {
        warmPx = grid.filter((px) => px - ambC >= 3.0).length;
      }

      const presence =
        typeof obj.presence === 'boolean'
          ? obj.presence
          : typeof obj.presence === 'number'
          ? obj.presence !== 0
          : maxC - ambC >= 3.0 && warmPx >= 3;

      return {
        presence,
        max_c: round1(maxC),
        amb_c: round1(ambC),
        grid,
        warm_px: warmPx,
        state: normalizePodState(obj.state),
        sensor_ok: typeof obj.sensor_ok === 'boolean' ? obj.sensor_ok : true,
        transport,
        timestampMs: nowMs,
        raw: line,
      };
    } catch {
      return null;
    }
  }

  // 2. Compact BLE ASCII path: "P:1,M:33.4,A:26.1"
  const bleMatch = /^P:([01]),M:(-?\d+(?:\.\d+)?),A:(-?\d+(?:\.\d+)?)$/i.exec(line);
  if (bleMatch) {
    const presence = bleMatch[1] === '1';
    const maxC = Number(bleMatch[2]);
    const ambC = Number(bleMatch[3]);
    if (!Number.isFinite(maxC) || !Number.isFinite(ambC)) return null;
    return {
      presence,
      max_c: round1(maxC),
      amb_c: round1(ambC),
      grid: null,
      warm_px: presence ? 6 : 0,
      sensor_ok: true,
      transport,
      timestampMs: nowMs,
      raw: line,
    };
  }

  return null;
}

/**
 * Generates a realistic 8x8 AMG8833 thermal frame for testing without hardware.
 * When `presenceActive` is true, renders a human-shaped Gaussian thermal blob
 * (head + shoulders/torso) gently swaying in FOV.
 */
export function generateMockThermalFrame(options: MockBlobOptions): IoTThermalFrame {
  const {
    presenceActive,
    centerX = 3.5,
    centerY = 3.6,
    ambientC = 25.8,
    peakDeltaC = 7.8,
    phase = 0,
    state = 'READY',
  } = options;

  const swayX = Math.sin(phase * 0.9) * 0.35;
  const swayY = Math.cos(phase * 0.6) * 0.25;
  const cx = Math.max(0.5, Math.min(6.5, centerX + (presenceActive ? swayX : 0)));
  const cy = Math.max(0.5, Math.min(6.5, centerY + (presenceActive ? swayY : 0)));
  const pulse = Math.sin(phase * 1.4) * 0.25;

  const grid: number[] = new Array(64);
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      // Deterministic micro-ripple + slight sensor noise (~±0.25 C)
      const jitter =
        Math.sin(phase * 2.1 + row * 1.7 + col * 2.3) * 0.18 +
        (Math.random() - 0.5) * 0.28;
      // Subtle cool corner gradient typical of a gym wall/rack background
      const bgGrad = (row - 3.5) * 0.06;
      let temp = ambientC + bgGrad + jitter;

      if (presenceActive) {
        // Primary torso thermal blob
        const dxTorso = (col - cx) / 1.55;
        const dyTorso = (row - (cy + 0.55)) / 1.95;
        const torsoHeat = (peakDeltaC + pulse) * Math.exp(-(dxTorso * dxTorso + dyTorso * dyTorso));

        // Secondary head thermal hotspot slightly above torso center
        const dxHead = (col - cx) / 0.95;
        const dyHead = (row - (cy - 1.35)) / 0.95;
        const headHeat = (peakDeltaC * 0.92) * Math.exp(-(dxHead * dxHead + dyHead * dyHead));

        temp += Math.max(torsoHeat, headHeat);
      }

      grid[row * 8 + col] = round1(temp);
    }
  }

  const sorted = [...grid].sort((a, b) => a - b);
  const ambC = sorted[12]; // 20th percentile background
  const maxC = sorted[63]; // Peak pixel
  const warmPx = grid.filter((t) => t - ambC >= 3.0).length;
  const presence = maxC - ambC >= 3.0 && warmPx >= 3;

  return {
    presence,
    max_c: round1(maxC),
    amb_c: round1(ambC),
    grid,
    warm_px: warmPx,
    state,
    sensor_ok: true,
    transport: 'mock',
    timestampMs: Date.now(),
  };
}

/**
 * Maps a thermal pixel (°C) relative to ambient background onto the Spatial Spotter
 * heatmap ramp: cool-dark (#0B1120) -> slate-indigo -> amber (#F59E0B) -> lime (#B8FF00) -> hot glow.
 */
export function thermalTempToHex(tempC: number, ambC: number): string {
  const delta = tempC - ambC;
  const stops: Array<{ d: number; r: number; g: number; b: number }> = [
    { d: -0.5, r: 11, g: 17, b: 32 },   // Cool dark background (#0B1120)
    { d: 1.2, r: 30, g: 45, b: 78 },    // Cool slate-indigo
    { d: 3.0, r: 190, g: 110, b: 20 },  // Presence threshold warm amber
    { d: 5.2, r: 245, g: 158, b: 11 },  // Bright amber (#F59E0B)
    { d: 7.4, r: 184, g: 255, b: 0 },   // Spatial Spotter lime (#B8FF00)
    { d: 9.5, r: 240, g: 255, b: 150 }, // Peak body heat highlight
  ];

  if (delta <= stops[0].d) {
    return '#0b1120';
  }
  const last = stops[stops.length - 1];
  if (delta >= last.d) {
    return '#f0ff96';
  }

  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (delta >= a.d && delta <= b.d) {
      const t = (delta - a.d) / (b.d - a.d);
      const r = Math.round(a.r + (b.r - a.r) * t);
      const g = Math.round(a.g + (b.g - a.g) * t);
      const bl = Math.round(a.b + (b.b - a.b) * t);
      return (
        '#' +
        r.toString(16).padStart(2, '0') +
        g.toString(16).padStart(2, '0') +
        bl.toString(16).padStart(2, '0')
      );
    }
  }
  return '#0b1120';
}

// ---------------------------------------------------------------------------
// SpatialSpotterIoTBridge Class
// ---------------------------------------------------------------------------
export class SpatialSpotterIoTBridge {
  private callbacks: IoTBridgeCallbacks;
  private wakeCooldownMs: number;
  private bleChunkDelayMs: number;
  private mockIntervalMs: number;

  private activeTransport: IoTTransport | null = null;
  private deviceName = '';
  private lastPresence = false;
  private lastWakeMs = 0;
  private lastFrame: IoTThermalFrame | null = null;
  private currentState: IoTPodState = 'IDLE';
  private currentCue = '';

  // Web Serial handles
  private serialPort: WebSerialPortLike | null = null;
  private serialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private serialWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private serialLineBuffer = '';
  private serialDisconnectListener: EventListener | null = null;
  private serialStopRequested = false;

  // Web Bluetooth handles
  private bleDevice: BluetoothDeviceLike | null = null;
  private bleRxChar: BluetoothCharacteristicLike | null = null;
  private bleTxChar: BluetoothCharacteristicLike | null = null;
  private bleLineBuffer = '';
  private bleNotifyListener: EventListener | null = null;
  private bleDisconnectListener: EventListener | null = null;
  private bleWriteQueue: Promise<void> = Promise.resolve();

  // Mock simulator handles
  private mockTimerId: ReturnType<typeof setInterval> | null = null;
  private mockPresenceActive = false;
  private mockCenterX = 3.5;
  private mockCenterY = 3.6;
  private mockPhase = 0;

  constructor(callbacks: IoTBridgeCallbacks = {}, options: IoTBridgeOptions = {}) {
    this.callbacks = { ...callbacks };
    this.wakeCooldownMs = options.wakeCooldownMs ?? 3000;
    this.bleChunkDelayMs = options.bleChunkDelayMs ?? 25;
    this.mockIntervalMs = options.mockIntervalMs ?? 150;
  }

  public setCallbacks(callbacks: Partial<IoTBridgeCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  public isConnected(): boolean {
    return this.activeTransport !== null;
  }

  public getTransport(): IoTTransport | null {
    return this.activeTransport;
  }

  public getDeviceName(): string {
    return this.deviceName;
  }

  public getLastFrame(): IoTThermalFrame | null {
    return this.lastFrame;
  }

  public getCapabilities(): IoTBrowserCapabilities {
    return getIoTBrowserCapabilities();
  }

  // -------------------------------------------------------------------------
  // Transport 1: Chrome Web Serial (115200 baud)
  // -------------------------------------------------------------------------
  public async connectSerial(): Promise<boolean> {
    const nav = (typeof navigator !== 'undefined' ? (navigator as unknown as ExtendedNavigator) : {}) || {};
    if (!nav.serial || typeof nav.serial.requestPort !== 'function') {
      this.notifyUnavailable('Web Serial API is not supported in this browser.');
      return false;
    }

    try {
      await this.disconnectInternal(false);

      const port = await nav.serial.requestPort();
      await port.open({ baudRate: IOT_SERIAL_BAUD_RATE });

      this.serialPort = port;
      this.serialStopRequested = false;
      this.serialLineBuffer = '';
      this.activeTransport = 'serial';
      this.deviceName = 'TinyScreen+ USB (115200)';
      this.lastPresence = false;

      if (port.writable) {
        this.serialWriter = port.writable.getWriter();
      }

      if (typeof port.addEventListener === 'function') {
        this.serialDisconnectListener = () => {
          void this.handleUnexpectedDisconnect('USB serial cable disconnected.');
        };
        port.addEventListener('disconnect', this.serialDisconnectListener);
      }

      this.safeCallback(() =>
        this.callbacks.onConnect?.({ transport: 'serial', deviceName: this.deviceName })
      );

      // Start background non-blocking read loop
      void this.readSerialLoop(port);
      return true;
    } catch (err) {
      await this.disconnectInternal(false);
      this.notifyUnavailable(this.formatError(err, 'Serial port selection cancelled or failed.'));
      return false;
    }
  }

  private async readSerialLoop(port: WebSerialPortLike): Promise<void> {
    const decoder = new TextDecoder();
    while (!this.serialStopRequested && port.readable && this.serialPort === port) {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        reader = port.readable.getReader();
        this.serialReader = reader;

        while (!this.serialStopRequested) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;

          this.serialLineBuffer += decoder.decode(value, { stream: true });
          const lines = this.serialLineBuffer.split(/\r?\n/);
          this.serialLineBuffer = lines.pop() ?? '';

          for (const line of lines) {
            this.handleIncomingLine(line, 'serial');
          }
        }
      } catch (err) {
        if (!this.serialStopRequested) {
          await this.handleUnexpectedDisconnect(
            this.formatError(err, 'Serial stream interrupted.')
          );
        }
        break;
      } finally {
        if (reader) {
          try {
            reader.releaseLock();
          } catch {
            // Lock already released
          }
        }
        if (this.serialReader === reader) {
          this.serialReader = null;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Transport 2: Chrome Web Bluetooth (Nordic UART Service, <=20-byte chunks)
  // -------------------------------------------------------------------------
  public async connectBluetooth(): Promise<boolean> {
    const nav = (typeof navigator !== 'undefined' ? (navigator as unknown as ExtendedNavigator) : {}) || {};
    if (!nav.bluetooth || typeof nav.bluetooth.requestDevice !== 'function') {
      this.notifyUnavailable('Web Bluetooth API is not supported in this browser.');
      return false;
    }

    try {
      await this.disconnectInternal(false);

      const device = await nav.bluetooth.requestDevice({
        filters: [
          { services: [NUS_SERVICE_UUID] },
          { namePrefix: 'SpotterPod' },
          { namePrefix: 'BlueNRG' },
          { namePrefix: 'TinyBLE' },
        ],
        optionalServices: [NUS_SERVICE_UUID],
      });

      if (!device.gatt) {
        this.notifyUnavailable('Selected BLE device does not expose a GATT server.');
        return false;
      }

      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(NUS_SERVICE_UUID);
      const rxChar = await service.getCharacteristic(NUS_RX_CHAR_UUID);
      const txChar = await service.getCharacteristic(NUS_TX_CHAR_UUID);

      this.bleDevice = device;
      this.bleRxChar = rxChar;
      this.bleTxChar = txChar;
      this.bleLineBuffer = '';
      this.activeTransport = 'bluetooth';
      this.deviceName = device.name || 'SpotterPod BLE';
      this.lastPresence = false;

      const decoder = new TextDecoder();
      this.bleNotifyListener = (event: Event) => {
        const target = event.target as BluetoothCharacteristicLike | null;
        const dataView = target?.value;
        if (!dataView) return;

        const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
        const text = decoder.decode(bytes, { stream: true });
        this.bleLineBuffer += text;

        // Handle both newline-delimited and single-packet BLE notifications
        if (this.bleLineBuffer.includes('\n') || this.bleLineBuffer.includes('\r')) {
          const lines = this.bleLineBuffer.split(/\r?\n/);
          this.bleLineBuffer = lines.pop() ?? '';
          for (const line of lines) {
            this.handleIncomingLine(line, 'bluetooth');
          }
        } else {
          // If a complete compact packet arrived without trailing '\n', parse immediately
          const direct = parseThermalLine(this.bleLineBuffer, 'bluetooth');
          if (direct) {
            this.bleLineBuffer = '';
            this.emitFrame(direct);
          } else if (this.bleLineBuffer.length > 128) {
            this.bleLineBuffer = '';
          }
        }
      };

      txChar.addEventListener('characteristicvaluechanged', this.bleNotifyListener);
      await txChar.startNotifications();

      this.bleDisconnectListener = () => {
        void this.handleUnexpectedDisconnect('BLE pod disconnected.');
      };
      device.addEventListener('gattserverdisconnected', this.bleDisconnectListener);

      this.safeCallback(() =>
        this.callbacks.onConnect?.({ transport: 'bluetooth', deviceName: this.deviceName })
      );
      return true;
    } catch (err) {
      await this.disconnectInternal(false);
      this.notifyUnavailable(this.formatError(err, 'Bluetooth pairing cancelled or failed.'));
      return false;
    }
  }

  /**
   * Convenience auto-connector: prefers Web Serial when available, else Web Bluetooth.
   * Always fails gracefully with `onUnavailable("IoT unavailable")`.
   */
  public async connectAuto(): Promise<boolean> {
    const caps = this.getCapabilities();
    if (caps.serial) {
      return this.connectSerial();
    }
    if (caps.bluetooth) {
      return this.connectBluetooth();
    }
    this.notifyUnavailable('Neither Web Serial nor Web Bluetooth is available.');
    return false;
  }

  // -------------------------------------------------------------------------
  // Transport 3: Hardware-Free 8x8 Mock Thermal Blob Simulator
  // -------------------------------------------------------------------------
  public startMock(initialPresence = false): void {
    void this.disconnectInternal(false);
    this.activeTransport = 'mock';
    this.deviceName = 'Mock AMG8833 Thermal Pod';
    this.mockPresenceActive = initialPresence;
    this.lastPresence = false;
    this.mockPhase = 0;

    this.safeCallback(() =>
      this.callbacks.onConnect?.({ transport: 'mock', deviceName: this.deviceName })
    );

    const tick = () => {
      if (this.activeTransport !== 'mock') return;
      this.mockPhase += 0.25;
      const frame = generateMockThermalFrame({
        presenceActive: this.mockPresenceActive,
        centerX: this.mockCenterX,
        centerY: this.mockCenterY,
        phase: this.mockPhase,
        state: this.currentState,
      });
      this.emitFrame(frame);
    };

    tick();
    this.mockTimerId = setInterval(tick, this.mockIntervalMs);
  }

  public setMockPresence(active: boolean): void {
    this.mockPresenceActive = active;
    if (this.activeTransport === 'mock') {
      const frame = generateMockThermalFrame({
        presenceActive: this.mockPresenceActive,
        centerX: this.mockCenterX,
        centerY: this.mockCenterY,
        phase: this.mockPhase,
        state: this.currentState,
      });
      this.emitFrame(frame);
    }
  }

  public setMockBlobPosition(centerX: number, centerY: number): void {
    this.mockCenterX = Math.max(0, Math.min(7, centerX));
    this.mockCenterY = Math.max(0, Math.min(7, centerY));
  }

  // -------------------------------------------------------------------------
  // Outbound Commands to TinyScreen+ OLED (STATE:* and CUE:*)
  // -------------------------------------------------------------------------
  public async sendState(state: IoTPodState): Promise<boolean> {
    this.currentState = state;
    return this.sendRawCommand(`STATE:${state}\n`);
  }

  public async sendCue(headline: string): Promise<boolean> {
    const clean = sanitizeCueHeadline(headline, 40);
    this.currentCue = clean;
    return this.sendRawCommand(`CUE:${clean}\n`);
  }

  public getCurrentState(): IoTPodState {
    return this.currentState;
  }

  public getCurrentCue(): string {
    return this.currentCue;
  }

  public async sendRawCommand(command: string): Promise<boolean> {
    if (!this.activeTransport) {
      return false;
    }

    const line = command.endsWith('\n') ? command : `${command}\n`;

    if (this.activeTransport === 'mock') {
      return true;
    }

    if (this.activeTransport === 'serial') {
      if (!this.serialWriter) {
        this.notifyUnavailable('Serial writer is not ready.');
        return false;
      }
      try {
        await this.serialWriter.write(new TextEncoder().encode(line));
        return true;
      } catch (err) {
        await this.handleUnexpectedDisconnect(this.formatError(err, 'Serial write failed.'));
        return false;
      }
    }

    if (this.activeTransport === 'bluetooth') {
      if (!this.bleRxChar || !this.bleDevice?.gatt?.connected) {
        await this.handleUnexpectedDisconnect('BLE RX characteristic unavailable.');
        return false;
      }
      const chunks = chunkBlePayload(line, BLE_MAX_CHUNK_BYTES);
      return this.enqueueBleChunks(chunks);
    }

    return false;
  }

  private enqueueBleChunks(chunks: Uint8Array<ArrayBuffer>[]): Promise<boolean> {
    let ok = true;
    this.bleWriteQueue = this.bleWriteQueue.then(async () => {
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (!this.bleRxChar || !this.bleDevice?.gatt?.connected) {
          ok = false;
          return;
        }
        try {
          if (typeof this.bleRxChar.writeValueWithoutResponse === 'function') {
            await this.bleRxChar.writeValueWithoutResponse(chunk);
          } else if (typeof this.bleRxChar.writeValueWithResponse === 'function') {
            await this.bleRxChar.writeValueWithResponse(chunk);
          } else if (typeof this.bleRxChar.writeValue === 'function') {
            await this.bleRxChar.writeValue(chunk);
          } else {
            ok = false;
            return;
          }
          if (i < chunks.length - 1 && this.bleChunkDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, this.bleChunkDelayMs));
          }
        } catch (err) {
          ok = false;
          await this.handleUnexpectedDisconnect(this.formatError(err, 'BLE write failed.'));
          return;
        }
      }
    });

    return this.bleWriteQueue.then(() => ok).catch(() => false);
  }

  // -------------------------------------------------------------------------
  // Disconnect & Clean Resource Teardown
  // -------------------------------------------------------------------------
  public async disconnect(): Promise<void> {
    await this.disconnectInternal(true, 'Disconnected by user.');
  }

  private async handleUnexpectedDisconnect(detail: string): Promise<void> {
    const wasConnected = this.activeTransport !== null;
    await this.disconnectInternal(wasConnected, detail);
    this.notifyUnavailable(detail);
  }

  private async disconnectInternal(emitDisconnect: boolean, reason = 'Disconnected'): Promise<void> {
    const wasConnected = this.activeTransport !== null;
    this.activeTransport = null;
    this.deviceName = '';
    this.lastPresence = false;

    // Stop mock timer
    if (this.mockTimerId !== null) {
      clearInterval(this.mockTimerId);
      this.mockTimerId = null;
    }

    // Teardown Web Serial safely
    this.serialStopRequested = true;
    const reader = this.serialReader;
    this.serialReader = null;
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation errors on already-closed streams
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore
      }
    }

    const writer = this.serialWriter;
    this.serialWriter = null;
    if (writer) {
      try {
        await writer.close();
      } catch {
        // Ignore
      }
      try {
        writer.releaseLock();
      } catch {
        // Ignore
      }
    }

    const port = this.serialPort;
    this.serialPort = null;
    if (port) {
      if (this.serialDisconnectListener && typeof port.removeEventListener === 'function') {
        port.removeEventListener('disconnect', this.serialDisconnectListener);
      }
      this.serialDisconnectListener = null;
      try {
        await port.close();
      } catch {
        // Port may already be physically unplugged
      }
    }

    // Teardown Web Bluetooth safely
    const txChar = this.bleTxChar;
    this.bleTxChar = null;
    if (txChar && this.bleNotifyListener) {
      try {
        txChar.removeEventListener('characteristicvaluechanged', this.bleNotifyListener);
      } catch {
        // Ignore
      }
      try {
        await txChar.stopNotifications?.();
      } catch {
        // Ignore
      }
    }
    this.bleNotifyListener = null;
    this.bleRxChar = null;

    const device = this.bleDevice;
    this.bleDevice = null;
    if (device) {
      if (this.bleDisconnectListener) {
        try {
          device.removeEventListener('gattserverdisconnected', this.bleDisconnectListener);
        } catch {
          // Ignore
        }
      }
      this.bleDisconnectListener = null;
      try {
        if (device.gatt?.connected) {
          device.gatt.disconnect();
        }
      } catch {
        // Ignore
      }
    }

    if (emitDisconnect && wasConnected) {
      this.safeCallback(() => this.callbacks.onDisconnect?.(reason));
    }
  }

  // -------------------------------------------------------------------------
  // Internal Frame Dispatch & Graceful Error Handling
  // -------------------------------------------------------------------------
  private handleIncomingLine(line: string, transport: IoTTransport): void {
    const frame = parseThermalLine(line, transport);
    if (!frame) return;
    this.emitFrame(frame);
  }

  private emitFrame(frame: IoTThermalFrame): void {
    this.lastFrame = frame;
    const prevPresence = this.lastPresence;
    this.lastPresence = frame.presence;

    this.safeCallback(() => this.callbacks.onFrame?.(frame));

    // Fire `onPresenceWake` cleanly on rising edge (false -> true) subject to cooldown
    if (!prevPresence && frame.presence) {
      const now = frame.timestampMs || Date.now();
      if (now - this.lastWakeMs >= this.wakeCooldownMs) {
        this.lastWakeMs = now;
        this.safeCallback(() => this.callbacks.onPresenceWake?.(frame));
      }
    }
  }

  private notifyUnavailable(detail?: string): void {
    this.safeCallback(() => this.callbacks.onUnavailable?.(IOT_UNAVAILABLE_MESSAGE, detail));
  }

  private safeCallback(fn: () => void): void {
    try {
      fn();
    } catch {
      // Never allow consumer callback errors to destabilize transport teardown
    }
  }

  private formatError(err: unknown, fallback: string): string {
    if (err instanceof Error && err.message) {
      return err.message;
    }
    if (typeof err === 'string' && err.trim()) {
      return err.trim();
    }
    return fallback;
  }
}

export function createIoTBridge(
  callbacks: IoTBridgeCallbacks = {},
  options: IoTBridgeOptions = {}
): SpatialSpotterIoTBridge {
  return new SpatialSpotterIoTBridge(callbacks, options);
}
