import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  BellOff,
  Cpu,
  Heart,
  QrCode,
  Radio,
  RotateCcw,
  Sparkles,
  Watch,
} from 'lucide-react';
import { useSession } from '../context/SessionContext';
import { CameraAngle, LiftOverride, PhoneStatus } from '../types';

function PhonePill({ status }: { status?: PhoneStatus; angle: CameraAngle }) {
  const angle = status?.angle || 'front';
  const connected = status?.connected ?? false;
  const ready = status?.ready ?? false;
  const recording = status?.recording ?? false;
  const uploaded = status?.upload_status === 'uploaded';

  let dotClass = 'bg-slate-600';
  let borderClass = 'border-[#242D3D] text-slate-400 bg-[#11151C]';
  let subLabel = 'off';

  if (recording) {
    dotClass = 'bg-red-500 animate-ping';
    borderClass = 'border-red-500/60 text-red-200 bg-red-950/40';
    subLabel = 'REC';
  } else if (uploaded) {
    dotClass = 'bg-[#B8FF00]';
    borderClass = 'border-[#B8FF00]/60 text-[#B8FF00] bg-[#B8FF00]/10';
    subLabel = 'up✓';
  } else if (ready) {
    dotClass = 'bg-[#B8FF00]';
    borderClass = 'border-[#B8FF00]/40 text-slate-100 bg-[#151C14]';
    subLabel = 'ready';
  } else if (connected) {
    dotClass = 'bg-amber-400';
    borderClass = 'border-amber-500/40 text-amber-200 bg-amber-950/30';
    subLabel = !status?.camera_on ? 'cam off' : 'portrait';
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono border transition-colors ${borderClass}`}
      title={`${angle.toUpperCase()} camera: ${subLabel}`}
    >
      <span className={`w-2 h-2 rounded-full ${dotClass}`} />
      <span className="uppercase font-semibold">{angle}</span>
      <span className="text-[10px] opacity-75 hidden xl:inline">· {subLabel}</span>
    </span>
  );
}

export const TopBar: React.FC = () => {
  const {
    roomCode,
    setRoomCode,
    wsConnected,
    config,
    session,
    iotConnected,
    setLiftOverride,
    loadGoldenSet,
    clearRoom,
    connectIoTPod,
    checkWearOSStatus,
  } = useSession();

  const navigate = useNavigate();
  const location = useLocation();
  const [editingRoom, setEditingRoom] = useState(false);
  const [roomDraft, setRoomDraft] = useState(roomCode);

  if (location.pathname.startsWith('/cam')) {
    return null;
  }

  const liftVal: LiftOverride = session?.lift_override || 'auto';
  const watchConnected = session?.watch?.connected ?? false;
  const watchBpm = session?.watch?.bpm;
  const watchAlertsOff = config ? !config.watch_alerts_enabled && !watchConnected : false;

  const submitRoomChange = (e: React.FormEvent) => {
    e.preventDefault();
    setRoomCode(roomDraft);
    setEditingRoom(false);
  };

  return (
    <header className="sticky top-0 z-40 w-full border-b border-[#242D3D] bg-[#090B0E]/95 backdrop-blur-md">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        {/* Left cluster: Brand + Room Code + 3 Camera Pills */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <Link
            to="/workout"
            className="flex items-center gap-2 font-extrabold tracking-tight text-sm sm:text-base text-white hover:text-[#B8FF00] transition-colors"
          >
            <span className="w-2.5 h-2.5 rounded-sm bg-[#B8FF00] inline-block shadow-[0_0_10px_#B8FF00]" />
            <span>SPATIAL SPOTTER</span>
          </Link>

          {/* Room Code Badge */}
          {editingRoom ? (
            <form onSubmit={submitRoomChange} className="inline-flex items-center">
              <input
                autoFocus
                value={roomDraft}
                onChange={(e) => setRoomDraft(e.target.value.toUpperCase())}
                onBlur={() => {
                  setRoomCode(roomDraft);
                  setEditingRoom(false);
                }}
                maxLength={10}
                className="w-24 px-2 py-0.5 text-xs font-mono uppercase rounded bg-[#181E29] border border-[#B8FF00] text-white focus:outline-none"
              />
            </form>
          ) : (
            <button
              onClick={() => {
                setRoomDraft(roomCode);
                setEditingRoom(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#11151C] border border-[#242D3D] hover:border-slate-500 text-xs font-mono"
              title="Click to switch room code"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  wsConnected ? 'bg-[#B8FF00] shadow-[0_0_6px_#B8FF00]' : 'bg-red-500'
                }`}
              />
              <span className="text-slate-400">ROOM</span>
              <span className="font-bold text-white">{roomCode}</span>
              <span className="text-[10px] text-slate-400">
                {wsConnected ? 'live' : 'offline'}
              </span>
            </button>
          )}

          {/* 3 Phone Status Pills */}
          <div className="flex items-center gap-1.5">
            {(['front', 'side', 'top'] as CameraAngle[]).map((ang) => (
              <PhonePill key={ang} angle={ang} status={session?.phones?.[ang]} />
            ))}
          </div>
        </div>

        {/* Center/Right Controls: Lift Override + Pair + Golden 1/2 + Clear + Model/Watch/IoT Badges */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Lift Override Dropdown */}
          <select
            aria-label="Lift override"
            value={liftVal}
            onChange={(e) => setLiftOverride(e.target.value as LiftOverride)}
            className="px-2.5 py-1 rounded-md bg-[#11151C] border border-[#242D3D] text-xs font-medium text-slate-200 focus:outline-none focus:border-[#B8FF00]"
          >
            <option value="auto">Lift: Auto-detect</option>
            <option value="ohp">Lift: Shoulder Press (OHP)</option>
            <option value="bench">Lift: Bench Press</option>
            <option value="squat">Lift: Squat</option>
          </select>

          <button
            onClick={() => navigate('/pair')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors ${
              location.pathname === '/pair'
                ? 'bg-[#B8FF00] text-black border-[#B8FF00]'
                : 'bg-[#11151C] text-slate-200 border-[#242D3D] hover:border-[#B8FF00]/60'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Pair phones</span>
          </button>

          <button
            onClick={() => loadGoldenSet(1)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[#181E29] hover:bg-[#222B3B] text-[#B8FF00] border border-[#B8FF00]/30 transition-colors"
            title="Load Golden Set 1 (Seated Shoulder Press with faults + fatigue)"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Golden 1</span>
          </button>

          <button
            onClick={() => loadGoldenSet(2)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[#181E29] hover:bg-[#222B3B] text-[#B8FF00] border border-[#B8FF00]/30 transition-colors"
            title="Load Golden Set 2 (Follow-up improved Shoulder Press)"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Golden 2</span>
          </button>

          <button
            onClick={clearRoom}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#11151C] hover:bg-red-950/40 text-slate-300 hover:text-red-300 border border-[#242D3D] hover:border-red-500/40 transition-colors"
            title="Clear session sets & uploads"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>

          {/* Info Badges: AI Models, Watch Alerts Off Warning, Optional Wear OS HR, Optional IoT Pod */}
          <div className="hidden lg:flex items-center gap-1.5 pl-1 border-l border-[#242D3D]">
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#11151C] border border-[#242D3D] text-[11px] font-mono text-slate-300"
              title={`Pose: ${config?.pose_model_name || 'MediaPipe Heavy'} · LLM: ${
                config?.gemini_model || 'gemini-2.5-flash'
              }`}
            >
              <Cpu className="w-3 h-3 text-[#B8FF00]" />
              <span>{config?.gemini_model || 'Gemini'} · MP Heavy</span>
            </span>

            {watchAlertsOff && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-950/40 border border-amber-500/40 text-[11px] font-medium text-amber-300"
                title="Set NTFY_TOPIC in .env to push live cues to your Pixel Watch"
              >
                <BellOff className="w-3 h-3" />
                <span>Watch alerts off</span>
              </span>
            )}

            <button
              onClick={checkWearOSStatus}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-mono transition-colors ${
                watchConnected
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#11151C] border-[#242D3D] text-slate-400 hover:text-slate-200'
              }`}
              title="Optional Tier 2 Wear OS live heart-rate & haptic companion"
            >
              {watchConnected ? (
                <>
                  <Heart className="w-3 h-3 text-red-400 fill-red-400 animate-pulse" />
                  <span>{watchBpm ?? '--'} BPM</span>
                </>
              ) : (
                <>
                  <Watch className="w-3 h-3" />
                  <span>Wear OS</span>
                </>
              )}
            </button>

            <button
              onClick={connectIoTPod}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-mono transition-colors ${
                iotConnected
                  ? 'bg-[#B8FF00]/15 border-[#B8FF00]/50 text-[#B8FF00]'
                  : 'bg-[#11151C] border-[#242D3D] text-slate-400 hover:text-slate-200'
              }`}
              title="Optional Tier 3 IoT Thermal Wake-Up Pod (Web Serial)"
            >
              <Radio className="w-3 h-3" />
              <span>{iotConnected ? 'Pod Ready' : 'IoT Pod'}</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
