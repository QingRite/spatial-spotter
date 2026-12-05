import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BellOff,
  Check,
  ChevronDown,
  Cpu,
  Heart,
  Radio,
  RotateCcw,
  Sparkles,
  Watch,
} from 'lucide-react';
import { useSession } from '../context/SessionContext';
import { CameraAngle, LiftOverride, PhoneStatus } from '../types';

const WORKFLOW_STEPS = [
  { path: '/workout', num: 1, label: 'Plan' },
  { path: '/pair', num: 2, label: 'Pair' },
  { path: '/record', num: 3, label: 'Record' },
  { path: '/result', num: 4, label: 'Results' },
  { path: '/summary', num: 5, label: 'Summary' },
];

function PhonePill({
  status,
  angle: fallbackAngle,
  onClick,
}: {
  status?: PhoneStatus;
  angle: CameraAngle;
  onClick: () => void;
}) {
  const angle = status?.angle || fallbackAngle;
  const connected = status?.connected ?? false;
  const ready = status?.ready ?? false;
  const recording = status?.recording ?? false;
  const uploaded = status?.upload_status === 'uploaded';

  let borderClass = 'border-[#242D3D] text-slate-400 bg-[#11151C] hover:border-slate-500';
  let subLabel = 'off';
  let iconNode: React.ReactNode = <span className="w-2 h-2 rounded-full bg-slate-600" />;

  if (recording) {
    borderClass = 'border-red-500/60 text-red-200 bg-red-950/40';
    subLabel = 'REC';
    iconNode = <span className="w-2 h-2 rounded-full bg-red-500 animate-ping" />;
  } else if (uploaded) {
    borderClass = 'border-[#B8FF00]/60 text-[#B8FF00] bg-[#B8FF00]/10';
    subLabel = 'up✓';
    iconNode = <Check className="w-3 h-3 text-[#B8FF00]" />;
  } else if (ready) {
    borderClass = 'border-[#B8FF00]/40 text-slate-100 bg-[#151C14] hover:border-[#B8FF00]';
    subLabel = 'ready';
    iconNode = <Check className="w-3 h-3 text-[#B8FF00]" />;
  } else if (connected) {
    borderClass = 'border-amber-500/40 text-amber-200 bg-amber-950/30 hover:border-amber-400';
    subLabel = !status?.camera_on
      ? 'cam off'
      : angle === 'front'
      ? 'need port.'
      : 'need land.';
    iconNode = <AlertTriangle className="w-3 h-3 text-amber-400" />;
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono border transition-colors ${borderClass}`}
      title={`${angle.toUpperCase()} camera: ${subLabel} — click to open camera pairing`}
    >
      {iconNode}
      <span className="uppercase font-semibold">{angle}</span>
      <span className="text-[11px] opacity-80 hidden md:inline">· {subLabel}</span>
    </button>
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
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setDemoMenuOpen(false);
        setConfirmClear(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDemoMenuOpen(false);
        setConfirmClear(false);
        setEditingRoom(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  if (location.pathname.startsWith('/cam')) {
    return null;
  }

  const liftVal: LiftOverride = session?.lift_override || 'auto';
  const watchConnected = session?.watch?.connected ?? false;
  const watchBpm = session?.watch?.bpm;
  const watchAlertsOff = config ? !config.watch_alerts_enabled && !watchConnected : false;
  const showStepper = !location.pathname.startsWith('/login');
  const activeStepIdx = WORKFLOW_STEPS.findIndex((s) =>
    location.pathname.startsWith(s.path)
  );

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
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setRoomDraft(roomCode);
                    setEditingRoom(false);
                  }
                }}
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
              <span className="text-[11px] text-slate-400">
                {wsConnected ? 'live' : 'offline'}
              </span>
            </button>
          )}

          {/* 3 Phone Status Pills (click any pill to open /pair) */}
          <div className="flex items-center gap-1.5">
            {(['front', 'side', 'top'] as CameraAngle[]).map((ang) => (
              <PhonePill
                key={ang}
                angle={ang}
                status={session?.phones?.[ang]}
                onClick={() => navigate('/pair')}
              />
            ))}
          </div>
        </div>

        {/* Right Controls: Lift Override + Demo/Reset Menu + Hardware Status */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Lift Override Dropdown */}
          <select
            aria-label="Lift override"
            value={liftVal}
            onChange={(e) => setLiftOverride(e.target.value as LiftOverride)}
            className="px-2.5 py-1.5 rounded-lg bg-[#11151C] border border-[#242D3D] text-xs font-medium text-slate-200 focus:outline-none focus:border-[#B8FF00]"
          >
            <option value="auto">Lift: Auto-detect</option>
            <option value="ohp">Lift: Shoulder Press (OHP)</option>
            <option value="bench">Lift: Bench Press</option>
            <option value="squat">Lift: Squat</option>
          </select>

          {/* Grouped Demo & Reset Menu (reduces top-bar clutter & adds Clear confirmation) */}
          <div className="relative" ref={menuRef}>
            <button
              onClick={() => {
                setDemoMenuOpen((v) => !v);
                setConfirmClear(false);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#181E29] hover:bg-[#222B3B] text-[#B8FF00] border border-[#B8FF00]/30 transition-colors"
              aria-expanded={demoMenuOpen}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Demo &amp; Reset</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>

            {demoMenuOpen && (
              <div className="absolute right-0 mt-2 w-56 rounded-xl bg-[#11151C] border border-[#242D3D] shadow-2xl p-1.5 space-y-1 z-50">
                <button
                  onClick={() => {
                    loadGoldenSet(1);
                    setDemoMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-[#B8FF00] hover:bg-[#181E29] transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Load Golden Set 1</span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">Faults</span>
                </button>

                <button
                  onClick={() => {
                    loadGoldenSet(2);
                    setDemoMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-[#B8FF00] hover:bg-[#181E29] transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Load Golden Set 2</span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">Improved</span>
                </button>

                <div className="my-1 border-t border-[#242D3D]" />

                {confirmClear ? (
                  <div className="p-2 rounded-lg bg-red-950/50 border border-red-500/50 space-y-2">
                    <p className="text-[11px] text-red-200 font-medium">
                      Clear all sets &amp; uploads in {roomCode}?
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => {
                          clearRoom();
                          setConfirmClear(false);
                          setDemoMenuOpen(false);
                        }}
                        className="flex-1 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-bold"
                      >
                        Yes, Clear
                      </button>
                      <button
                        onClick={() => setConfirmClear(false)}
                        className="px-2.5 py-1.5 rounded-md bg-[#181E29] text-slate-300 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmClear(true)}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-red-950/40 hover:text-red-300 transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Clear Room Session</span>
                  </button>
                )}

                <div className="my-1 border-t border-[#242D3D]" />

                <div className="px-3 py-1.5 text-[11px] font-mono text-slate-400 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <Cpu className="w-3 h-3 text-[#B8FF00] shrink-0" />
                    <span className="truncate">
                      {config?.gemini_model || 'Gemini'} · MP Heavy
                    </span>
                  </div>
                  {watchAlertsOff && (
                    <div className="flex items-center gap-1.5 text-amber-300">
                      <BellOff className="w-3 h-3 shrink-0" />
                      <span>Watch alerts off</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Hardware Companions: Wear OS + IoT Pod */}
          <div className="hidden lg:flex items-center gap-1.5 pl-2 border-l border-[#242D3D]">
            <button
              onClick={checkWearOSStatus}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-mono transition-colors ${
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
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-mono transition-colors ${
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

      {/* Clickable Workflow Stepper (Visibility of System Status) */}
      {showStepper && (
        <nav
          aria-label="Session workflow steps"
          className="border-t border-[#1B2230] bg-[#0B0E13]"
        >
          <div className="max-w-[1440px] mx-auto px-3 sm:px-5 py-1.5 flex items-center gap-1 overflow-x-auto">
            {WORKFLOW_STEPS.map((step, idx) => {
              const isActive = idx === activeStepIdx;
              const isCompleted = activeStepIdx > idx;
              return (
                <React.Fragment key={step.path}>
                  <button
                    onClick={() => navigate(step.path)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                      isActive
                        ? 'bg-[#B8FF00]/15 text-[#B8FF00] font-semibold'
                        : isCompleted
                        ? 'text-slate-300 hover:text-white hover:bg-[#151B24]'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-[#151B24]'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-mono font-bold ${
                        isActive
                          ? 'bg-[#B8FF00] text-black'
                          : isCompleted
                          ? 'bg-[#1E293B] text-[#B8FF00]'
                          : 'bg-[#181E29] text-slate-400'
                      }`}
                    >
                      {isCompleted ? <Check className="w-2.5 h-2.5" /> : step.num}
                    </span>
                    <span>{step.label}</span>
                  </button>
                  {idx < WORKFLOW_STEPS.length - 1 && (
                    <span className="text-slate-700 text-xs select-none">/</span>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </nav>
      )}
    </header>
  );
};
