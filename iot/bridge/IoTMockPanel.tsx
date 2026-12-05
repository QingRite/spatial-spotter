import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BLE_MAX_CHUNK_BYTES,
  IOT_UNAVAILABLE_MESSAGE,
  IoTPodState,
  IoTThermalFrame,
  IoTTransport,
  SpatialSpotterIoTBridge,
  chunkBlePayload,
  getIoTBrowserCapabilities,
  sanitizeCueHeadline,
  thermalTempToHex,
} from './iotBridge';

export interface IoTMockPanelProps {
  /** Optional shared bridge instance (e.g. from SessionContext). Creates an isolated instance if omitted. */
  bridge?: SpatialSpotterIoTBridge;
  /** Fired on rising-edge FOV thermal presence (false -> true). */
  onPresenceWake?: (frame: IoTThermalFrame) => void;
  /** Fired when hardware is unplugged, denied, or unsupported ("IoT unavailable"). */
  onUnavailable?: (message: string, detail?: string) => void;
  /** Optional external Spatial Spotter capture state to mirror onto the TinyScreen+ OLED. */
  activeState?: IoTPodState;
  /** Optional external watch cue headline (e.g. next_set_watch_cue.headline) to mirror onto OLED. */
  activeCue?: string;
  className?: string;
}

const POD_STATES: IoTPodState[] = ['IDLE', 'READY', 'REC', 'ANALYZE'];
const CUE_PRESETS = ['Ribs down', 'Elbows 30 deg', 'Lockout stack', 'Slow eccentric'];

const DEFAULT_AMBIENT_GRID = Array.from({ length: 64 }, () => 25.8);

function stateAccentClasses(state: IoTPodState): { pill: string; oledText: string; oledBg: string } {
  switch (state) {
    case 'READY':
      return {
        pill: 'bg-[#B8FF00] text-black border-[#B8FF00]',
        oledText: '#090B0E',
        oledBg: '#B8FF00',
      };
    case 'REC':
      return {
        pill: 'bg-red-500 text-white border-red-400',
        oledText: '#FFFFFF',
        oledBg: '#EF4444',
      };
    case 'ANALYZE':
      return {
        pill: 'bg-amber-400 text-black border-amber-300',
        oledText: '#090B0E',
        oledBg: '#F59E0B',
      };
    case 'IDLE':
    default:
      return {
        pill: 'bg-slate-600 text-white border-slate-500',
        oledText: '#090B0E',
        oledBg: '#94A3B8',
      };
  }
}

export const IoTMockPanel: React.FC<IoTMockPanelProps> = ({
  bridge: externalBridge,
  onPresenceWake,
  onUnavailable,
  activeState,
  activeCue,
  className = '',
}) => {
  const internalBridgeRef = useRef<SpatialSpotterIoTBridge | null>(null);
  if (!externalBridge && !internalBridgeRef.current) {
    internalBridgeRef.current = new SpatialSpotterIoTBridge();
  }
  const bridge = externalBridge ?? internalBridgeRef.current!;

  const capabilities = useMemo(() => getIoTBrowserCapabilities(), []);

  const [transport, setTransport] = useState<IoTTransport | null>(bridge.getTransport());
  const [deviceName, setDeviceName] = useState<string>(bridge.getDeviceName());
  const [frame, setFrame] = useState<IoTThermalFrame | null>(bridge.getLastFrame());
  const [mockBlobActive, setMockBlobActive] = useState<boolean>(false);
  const [showCellTemps, setShowCellTemps] = useState<boolean>(true);
  const [hoveredCell, setHoveredCell] = useState<{ idx: number; temp: number } | null>(null);
  const [draggingGrid, setDraggingGrid] = useState<boolean>(false);

  const [podState, setPodState] = useState<IoTPodState>(activeState ?? 'READY');
  const [cueInput, setCueInput] = useState<string>(activeCue ?? 'Ribs down');
  const [sentCue, setSentCue] = useState<string>(activeCue ?? '');
  const [wakeCount, setWakeCount] = useState<number>(0);
  const [lastWakeAt, setLastWakeAt] = useState<string | null>(null);
  const [unavailableNotice, setUnavailableNotice] = useState<{
    message: string;
    detail?: string;
  } | null>(null);

  const onWakeRef = useRef(onPresenceWake);
  const onUnavailableRef = useRef(onUnavailable);
  onWakeRef.current = onPresenceWake;
  onUnavailableRef.current = onUnavailable;

  useEffect(() => {
    bridge.setCallbacks({
      onConnect: (info) => {
        setTransport(info.transport);
        setDeviceName(info.deviceName);
        setUnavailableNotice(null);
      },
      onDisconnect: () => {
        setTransport(null);
        setDeviceName('');
        setMockBlobActive(false);
      },
      onFrame: (nextFrame) => {
        setFrame(nextFrame);
      },
      onPresenceWake: (wakeFrame) => {
        setWakeCount((c) => c + 1);
        setLastWakeAt(new Date(wakeFrame.timestampMs).toLocaleTimeString());
        onWakeRef.current?.(wakeFrame);
      },
      onUnavailable: (message, detail) => {
        setUnavailableNotice({ message, detail });
        onUnavailableRef.current?.(message, detail);
      },
    });

    return () => {
      if (!externalBridge) {
        void bridge.disconnect();
      }
    };
  }, [bridge, externalBridge]);

  // Mirror external Spatial Spotter state / watch cue onto connected pod when props change
  useEffect(() => {
    if (!activeState) return;
    setPodState(activeState);
    if (bridge.isConnected()) {
      void bridge.sendState(activeState);
    }
  }, [activeState, bridge]);

  useEffect(() => {
    if (activeCue === undefined) return;
    const clean = sanitizeCueHeadline(activeCue, 40);
    setCueInput(clean);
    setSentCue(clean);
    if (bridge.isConnected()) {
      void bridge.sendCue(clean);
    }
  }, [activeCue, bridge]);

  const handleConnectSerial = useCallback(async () => {
    setUnavailableNotice(null);
    setMockBlobActive(false);
    await bridge.connectSerial();
  }, [bridge]);

  const handleConnectBluetooth = useCallback(async () => {
    setUnavailableNotice(null);
    setMockBlobActive(false);
    await bridge.connectBluetooth();
  }, [bridge]);

  const handleDisconnect = useCallback(async () => {
    setMockBlobActive(false);
    await bridge.disconnect();
  }, [bridge]);

  const handleToggleMockPresence = useCallback(() => {
    setUnavailableNotice(null);
    if (transport !== 'mock') {
      bridge.startMock(true);
      setMockBlobActive(true);
      return;
    }
    const next = !mockBlobActive;
    setMockBlobActive(next);
    bridge.setMockPresence(next);
  }, [bridge, mockBlobActive, transport]);

  const handleSendState = useCallback(
    async (nextState: IoTPodState) => {
      setPodState(nextState);
      if (bridge.isConnected()) {
        await bridge.sendState(nextState);
      }
    },
    [bridge]
  );

  const handleSendCue = useCallback(
    async (headline: string) => {
      const clean = sanitizeCueHeadline(headline, 40);
      setCueInput(clean);
      setSentCue(clean);
      if (bridge.isConnected()) {
        await bridge.sendCue(clean);
      }
    },
    [bridge]
  );

  const handleGridCellPointer = useCallback(
    (idx: number, isClick: boolean) => {
      if (transport !== 'mock') return;
      if (!isClick && !draggingGrid) return;
      const col = idx % 8;
      const row = Math.floor(idx / 8);
      bridge.setMockBlobPosition(col, row);
      if (!mockBlobActive && isClick) {
        setMockBlobActive(true);
        bridge.setMockPresence(true);
      }
    },
    [bridge, draggingGrid, mockBlobActive, transport]
  );

  const ambC = frame?.amb_c ?? 25.8;
  const maxC = frame?.max_c ?? 25.8;
  const deltaC = Math.round((maxC - ambC) * 10) / 10;
  const presence = frame?.presence ?? false;
  const warmPx = frame?.warm_px ?? 0;
  const isBleCompact = transport === 'bluetooth' && frame?.grid === null;

  const displayGrid = useMemo(() => {
    if (frame?.grid && frame.grid.length === 64) {
      return frame.grid;
    }
    if (isBleCompact) {
      // Visual placeholder synthesis in BLE compact mode (<=20 B packet carries P/M/A only)
      return Array.from({ length: 64 }, (_, idx) => {
        const col = idx % 8;
        const row = Math.floor(idx / 8);
        const dist = Math.hypot(col - 3.5, row - 3.5);
        const weight = Math.exp(-(dist * dist) / 5.2);
        return Math.round((ambC + Math.max(0, maxC - ambC) * weight) * 10) / 10;
      });
    }
    return DEFAULT_AMBIENT_GRID;
  }, [ambC, frame, isBleCompact, maxC]);

  const peakIdx = useMemo(() => {
    let best = 0;
    for (let i = 1; i < displayGrid.length; i++) {
      if (displayGrid[i] > displayGrid[best]) best = i;
    }
    return best;
  }, [displayGrid]);

  const cuePacketChunks = useMemo(() => {
    const clean = sanitizeCueHeadline(cueInput, 40);
    return chunkBlePayload(`CUE:${clean}\n`, BLE_MAX_CHUNK_BYTES);
  }, [cueInput]);

  const accent = stateAccentClasses(podState);

  return (
    <section
      className={`rounded-2xl bg-[#11151C] border border-[#242D3D] text-[#F1F5F9] p-4 sm:p-5 space-y-4 ${className}`}
      onPointerUp={() => setDraggingGrid(false)}
      onPointerLeave={() => setDraggingGrid(false)}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242D3D] pb-3.5">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                transport
                  ? 'bg-[#B8FF00] shadow-[0_0_8px_#B8FF00]'
                  : 'bg-slate-600'
              }`}
            />
            <h2 className="text-sm sm:text-base font-extrabold tracking-tight text-white">
              Tier 3 · IoT Thermal Wake-Up Pod
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border border-[#242D3D] bg-[#090B0E] text-slate-300">
              AMG8833 8×8 · Optional
            </span>
          </div>
          <p className="text-xs text-slate-400">
            TinyScreen+ (ASM2022) · BLE TinyShield (≤20 B) · Wireling P1
            {deviceName ? ` · Connected: ${deviceName}` : ' · Manual controls always active'}
          </p>
        </div>

        {/* Presence Pill */}
        <div
          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border font-mono text-xs font-bold transition-colors ${
            presence
              ? 'bg-[#B8FF00]/15 border-[#B8FF00] text-[#B8FF00] shadow-[0_0_16px_rgba(184,255,0,0.18)]'
              : 'bg-[#090B0E] border-[#242D3D] text-slate-400'
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              presence ? 'bg-[#B8FF00] animate-pulse' : 'bg-slate-600'
            }`}
          />
          <span>{presence ? 'FOV PRESENCE · WAKE' : 'FOV CLEAR'}</span>
        </div>
      </div>

      {/* Non-Blocking Graceful Fallback Banner */}
      {unavailableNotice && (
        <div
          role="status"
          className="rounded-xl bg-amber-950/35 border border-amber-500/45 px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs"
        >
          <div className="space-y-0.5">
            <p className="font-mono font-bold text-amber-300">
              {unavailableNotice.message || IOT_UNAVAILABLE_MESSAGE} — continuing with manual dashboard controls.
            </p>
            {unavailableNotice.detail && (
              <p className="text-amber-200/80">{unavailableNotice.detail}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setUnavailableNotice(null)}
            className="text-amber-300/80 hover:text-amber-100 font-mono text-[11px] px-1.5 py-0.5 rounded border border-amber-500/30"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Connection & Mock Action Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleConnectSerial}
          className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors ${
            transport === 'serial'
              ? 'bg-[#B8FF00] text-black border-[#B8FF00]'
              : 'bg-[#181E29] text-slate-200 border-[#242D3D] hover:border-[#B8FF00]/60'
          }`}
          title={
            capabilities.serial
              ? 'Connect TinyScreen+ over Chrome Web Serial at 115200 baud'
              : 'Web Serial unsupported in this browser (clicking triggers graceful fallback)'
          }
        >
          {transport === 'serial' ? 'USB Serial Connected' : 'Connect Web Serial (115200)'}
        </button>

        <button
          type="button"
          onClick={handleConnectBluetooth}
          className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors ${
            transport === 'bluetooth'
              ? 'bg-[#B8FF00] text-black border-[#B8FF00]'
              : 'bg-[#181E29] text-slate-200 border-[#242D3D] hover:border-[#B8FF00]/60'
          }`}
          title={
            capabilities.bluetooth
              ? 'Connect BLE TinyShield via Nordic UART Service (<=20-byte packets)'
              : 'Web Bluetooth unsupported in this browser (clicking triggers graceful fallback)'
          }
        >
          {transport === 'bluetooth' ? 'BLE Connected (≤20B)' : 'Connect Web Bluetooth (BLE)'}
        </button>

        <button
          type="button"
          onClick={handleToggleMockPresence}
          aria-pressed={mockBlobActive}
          className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors ${
            mockBlobActive
              ? 'bg-amber-500/20 text-amber-300 border-amber-400/70'
              : 'bg-[#181E29] text-[#B8FF00] border-[#B8FF00]/35 hover:border-[#B8FF00]'
          }`}
        >
          {mockBlobActive
            ? 'Mock Thermal Blob: ACTIVE (Click to Clear)'
            : 'Simulate Presence / Mock Thermal Blob'}
        </button>

        {transport && (
          <button
            type="button"
            onClick={handleDisconnect}
            className="ml-auto px-2.5 py-1.5 rounded-lg text-xs font-mono text-slate-300 hover:text-red-300 bg-[#090B0E] border border-[#242D3D] hover:border-red-500/50 transition-colors"
          >
            Disconnect
          </button>
        )}
      </div>

      {/* Main Split: Left 8x8 Heatmap Square | Right Telemetry + TinyScreen+ OLED Mirror */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Interactive 8x8 Thermal Heatmap Square */}
        <div className="lg:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
            <span>
              8×8 IR THERMAL ARRAY{' '}
              {transport === 'mock' && '· Drag to move lifter'}
              {isBleCompact && '· BLE summary'}
            </span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showCellTemps}
                onChange={(e) => setShowCellTemps(e.target.checked)}
                className="accent-[#B8FF00]"
              />
              <span>°C labels</span>
            </label>
          </div>

          <div className="relative aspect-square w-full max-w-[340px] mx-auto rounded-xl overflow-hidden border border-[#242D3D] bg-[#090B0E] p-1.5 select-none">
            <div className="grid grid-cols-8 grid-rows-8 gap-1 w-full h-full">
              {displayGrid.map((temp, idx) => {
                const bg = thermalTempToHex(temp, ambC);
                const isPeak = presence && idx === peakIdx;
                const isWarm = temp - ambC >= 3.0;
                return (
                  <div
                    key={idx}
                    onPointerDown={() => {
                      setDraggingGrid(true);
                      handleGridCellPointer(idx, true);
                    }}
                    onPointerEnter={() => {
                      setHoveredCell({ idx, temp });
                      handleGridCellPointer(idx, false);
                    }}
                    onPointerLeave={() => setHoveredCell(null)}
                    style={{ backgroundColor: bg }}
                    className={`rounded-[4px] flex items-center justify-center transition-colors duration-75 ${
                      transport === 'mock' ? 'cursor-crosshair' : 'cursor-default'
                    } ${isPeak ? 'ring-2 ring-white/90' : ''}`}
                    title={`Cell (${idx % 8}, ${Math.floor(idx / 8)}): ${temp.toFixed(1)}°C`}
                  >
                    {showCellTemps && (
                      <span
                        className={`text-[9px] font-mono tabular-nums leading-none ${
                          isWarm ? 'text-[#090B0E] font-bold' : 'text-slate-300/75'
                        }`}
                      >
                        {temp.toFixed(0)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {isBleCompact && (
              <div className="pointer-events-none absolute bottom-2.5 inset-x-2.5 rounded-lg bg-[#090B0E]/85 border border-[#242D3D] px-2.5 py-1 text-center font-mono text-[10px] text-amber-300">
                BLE ≤20 B compact link (P:{presence ? 1 : 0},M:{maxC.toFixed(1)},A:{ambC.toFixed(1)})
              </div>
            )}
          </div>

          {/* Color Scale Legend & Hover Readout */}
          <div className="max-w-[340px] mx-auto space-y-1">
            <div
              className="h-2 rounded-full border border-[#242D3D]"
              style={{
                background:
                  'linear-gradient(90deg, #0b1120 0%, #1e2d4e 22%, #be6e14 48%, #f59e0b 70%, #b8ff00 90%, #f0ff96 100%)',
              }}
            />
            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 tabular-nums">
              <span>Cool ({ambC.toFixed(1)}°C)</span>
              <span>
                {hoveredCell
                  ? `Px [${hoveredCell.idx % 8},${Math.floor(hoveredCell.idx / 8)}]: ${hoveredCell.temp.toFixed(1)}°C`
                  : '+3.0°C wake'}
              </span>
              <span className="text-[#B8FF00]">Hot ({maxC.toFixed(1)}°C)</span>
            </div>
          </div>
        </div>

        {/* Right: Telemetry Readouts + TinyScreen+ 96x64 OLED Preview & Commands */}
        <div className="lg:col-span-6 space-y-3.5">
          {/* Metric Tiles */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-[#090B0E] border border-[#242D3D] p-2.5">
              <p className="text-[10px] font-mono uppercase text-slate-400">Peak max_c</p>
              <p
                className={`text-lg font-mono font-extrabold tabular-nums mt-0.5 ${
                  presence ? 'text-[#B8FF00]' : 'text-white'
                }`}
              >
                {maxC.toFixed(1)}°C
              </p>
            </div>

            <div className="rounded-xl bg-[#090B0E] border border-[#242D3D] p-2.5">
              <p className="text-[10px] font-mono uppercase text-slate-400">Ambient amb_c</p>
              <p className="text-lg font-mono font-extrabold tabular-nums text-slate-200 mt-0.5">
                {ambC.toFixed(1)}°C
              </p>
            </div>

            <div className="rounded-xl bg-[#090B0E] border border-[#242D3D] p-2.5">
              <p className="text-[10px] font-mono uppercase text-slate-400">ΔT / Warm Px</p>
              <p
                className={`text-lg font-mono font-extrabold tabular-nums mt-0.5 ${
                  deltaC >= 3.0 ? 'text-amber-400' : 'text-slate-300'
                }`}
              >
                +{deltaC.toFixed(1)}° · {warmPx}
              </p>
            </div>
          </div>

          {/* Auto-Wake Telemetry Bar */}
          <div className="rounded-xl bg-[#090B0E] border border-[#242D3D] px-3 py-2 flex items-center justify-between text-[11px] font-mono">
            <span className="text-slate-400">
              Auto-wake events: <strong className="text-white tabular-nums">{wakeCount}</strong>
            </span>
            <span className="text-slate-400">
              {lastWakeAt ? `Last wake ${lastWakeAt}` : 'Waiting for lifter in FOV'}
            </span>
          </div>

          {/* TinyScreen+ 96x64 OLED Live Mirror */}
          <div className="rounded-xl bg-[#090B0E] border border-[#242D3D] p-3 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className="text-slate-300 font-semibold">TinyScreen+ 96×64 OLED Mirror</span>
              <span className="text-slate-500">
                BLE TX: {cuePacketChunks.length} chunk{cuePacketChunks.length === 1 ? '' : 's'} (≤20 B)
              </span>
            </div>

            {/* Simulated OLED Bezel (3:2 ratio matching 96x64) */}
            <div className="w-[240px] h-[160px] mx-auto rounded-lg bg-[#090B0E] border-2 border-[#2A3548] overflow-hidden flex flex-col justify-between shadow-inner">
              {/* OLED Header */}
              <div className="flex items-center justify-between px-2 py-1 bg-[#11151C] border-b border-[#242D3D] font-mono text-[11px]">
                <span
                  className="px-1.5 py-0.5 rounded-[3px] font-bold tracking-wide text-[10px]"
                  style={{ backgroundColor: accent.oledBg, color: accent.oledText }}
                >
                  {podState}
                </span>
                <span
                  className={`w-2 h-2 rounded-sm ${presence ? 'bg-[#B8FF00]' : 'bg-slate-600'}`}
                />
                <span className={`font-bold tabular-nums ${presence ? 'text-[#B8FF00]' : 'text-slate-100'}`}>
                  {maxC.toFixed(1)}C
                </span>
              </div>

              {/* OLED Main Cue Zone */}
              <div className="flex-1 flex items-center px-2.5 py-2 border-l-4 border-[#B8FF00] my-1.5 mx-1">
                <p className="font-mono font-bold text-[#B8FF00] text-lg leading-tight break-words">
                  {sentCue || 'SPATIAL SPOTTER'}
                </p>
              </div>

              {/* OLED Footer */}
              <div className="flex items-center justify-between px-2 py-1 bg-[#11151C] border-t border-[#242D3D] font-mono text-[10px]">
                <span className={presence ? 'text-[#B8FF00]' : 'text-slate-400'}>
                  {presence ? 'FOV:IN' : 'FOV:--'}
                </span>
                <span className="text-amber-400 tabular-nums">dT:{deltaC.toFixed(1)}</span>
                <span className="text-slate-300 uppercase">
                  {transport === 'bluetooth' ? 'BLE' : transport === 'serial' ? 'USB' : 'SIM'}
                </span>
              </div>
            </div>

            {/* Outbound STATE:* Controls */}
            <div className="grid grid-cols-4 gap-1.5">
              {POD_STATES.map((st) => {
                const active = podState === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => void handleSendState(st)}
                    className={`py-1 rounded-md text-[11px] font-mono font-bold border transition-colors ${
                      active
                        ? stateAccentClasses(st).pill
                        : 'bg-[#181E29] text-slate-300 border-[#242D3D] hover:border-slate-500'
                    }`}
                  >
                    {st}
                  </button>
                );
              })}
            </div>

            {/* Outbound CUE:<headline> Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendCue(cueInput);
              }}
              className="flex items-center gap-1.5"
            >
              <input
                type="text"
                value={cueInput}
                maxLength={40}
                onChange={(e) => setCueInput(e.target.value)}
                placeholder="CUE headline (e.g. Ribs down)"
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#11151C] border border-[#242D3D] focus:border-[#B8FF00] focus:outline-none text-xs font-mono text-white"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-[#B8FF00] hover:bg-[#a6e600] text-black font-mono font-bold text-xs"
              >
                Push Cue
              </button>
            </form>

            {/* Quick OHP Cue Presets */}
            <div className="flex flex-wrap gap-1.5">
              {CUE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => void handleSendCue(preset)}
                  className="px-2 py-0.5 rounded bg-[#181E29] hover:bg-[#222B3B] border border-[#242D3D] text-[10px] font-mono text-slate-300 hover:text-[#B8FF00]"
                >
                  {preset}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void handleSendCue('')}
                className="px-2 py-0.5 rounded bg-[#181E29] hover:bg-[#222B3B] border border-[#242D3D] text-[10px] font-mono text-slate-400"
              >
                Clear OLED Cue
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default IoTMockPanel;
