import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AppConfig,
  LiftOverride,
  RoomStateSnapshot,
  WorkoutPlanRow,
} from '../types';

export interface ToastMessage {
  id: number;
  text: string;
  variant: 'error' | 'warning' | 'info';
}

interface SessionContextValue {
  roomCode: string;
  setRoomCode: (code: string) => void;
  athleteName: string;
  setAthleteName: (name: string) => void;
  wsConnected: boolean;
  config: AppConfig | null;
  session: RoomStateSnapshot | null;
  selectedSetNumber: number;
  setSelectedSetNumber: (n: number) => void;
  restRemainingSec: number;
  startRestTimer: (sec: number) => void;
  skipRestTimer: () => void;
  addRestSeconds: (sec: number) => void;
  countdownRemaining: number | null;
  iotConnected: boolean;
  toasts: ToastMessage[];
  pushToast: (text: string, variant?: 'error' | 'warning' | 'info') => void;
  dismissToast: (id: number) => void;
  updatePlan: (plan: WorkoutPlanRow[], liftOverride?: LiftOverride) => Promise<void>;
  setLiftOverride: (lift: LiftOverride) => Promise<void>;
  startSet: () => Promise<void>;
  stopSet: () => Promise<void>;
  analyzeNow: (setNum?: number) => Promise<void>;
  loadGoldenSet: (goldenId: 1 | 2) => Promise<void>;
  clearRoom: () => Promise<void>;
  advanceNextSet: () => Promise<void>;
  connectIoTPod: () => Promise<void>;
  checkWearOSStatus: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

function getInitialRoomCode(): string {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get('room');
  if (fromUrl && fromUrl.trim()) {
    return fromUrl.trim().toUpperCase().slice(0, 10);
  }
  const saved = localStorage.getItem('spotter_room_code');
  if (saved && saved.trim()) {
    return saved.trim().toUpperCase();
  }
  const code = 'RACK01';
  localStorage.setItem('spotter_room_code', code);
  return code;
}

export function playGymBeep(freq = 880, durationMs = 130) {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.value = 0.14;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close().catch(() => {});
    }, durationMs);
  } catch {
    // Ignore autoplay restriction if user hasn't interacted yet
  }
}

export const SessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const isCamRoute = location.pathname.startsWith('/cam');

  const [roomCode, setRoomCodeState] = useState<string>(getInitialRoomCode);
  const [athleteName, setAthleteNameState] = useState<string>(
    () => localStorage.getItem('spotter_athlete_name') || ''
  );
  const [wsConnected, setWsConnected] = useState(false);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [session, setSession] = useState<RoomStateSnapshot | null>(null);
  const [selectedSetNumber, setSelectedSetNumber] = useState<number>(1);
  const [restRemainingSec, setRestRemainingSec] = useState<number>(0);
  const [countdownRemaining, setCountdownRemaining] = useState<number | null>(null);
  const [iotConnected, setIotConnected] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const countdownTimerRef = useRef<number | null>(null);

  const pushToast = useCallback(
    (text: string, variant: 'error' | 'warning' | 'info' = 'error') => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, text, variant }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 5500);
    },
    []
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const setRoomCode = useCallback((code: string) => {
    const norm = (code || 'RACK01').trim().toUpperCase().slice(0, 10) || 'RACK01';
    localStorage.setItem('spotter_room_code', norm);
    setRoomCodeState(norm);
  }, []);

  const setAthleteName = useCallback((name: string) => {
    localStorage.setItem('spotter_athlete_name', name);
    setAthleteNameState(name);
  }, []);

  // Fetch /api/config once on mount
  useEffect(() => {
    if (isCamRoute) return;
    fetch('/api/config')
      .then((r) => r.json())
      .then((data: AppConfig) => setConfig(data))
      .catch(() => {});
  }, [isCamRoute]);

  // Rest timer 1s tick
  useEffect(() => {
    if (restRemainingSec <= 0) return;
    const id = window.setInterval(() => {
      setRestRemainingSec((prev) => {
        if (prev <= 1) {
          playGymBeep(1046, 220);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [restRemainingSec]);

  const runLocalCountdown = useCallback((seconds: number) => {
    if (countdownTimerRef.current) {
      window.clearInterval(countdownTimerRef.current);
    }
    let rem = seconds;
    setCountdownRemaining(rem);
    playGymBeep(660, 110);

    countdownTimerRef.current = window.setInterval(() => {
      rem -= 1;
      if (rem > 0) {
        setCountdownRemaining(rem);
        playGymBeep(660, 110);
      } else {
        setCountdownRemaining(null);
        playGymBeep(1180, 260);
        if (countdownTimerRef.current) {
          window.clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
      }
    }, 1000);
  }, []);

  // Dashboard WebSocket connection (skipped on /cam phone page which manages its own role socket)
  useEffect(() => {
    if (isCamRoute) return;

    let cancelled = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/${encodeURIComponent(roomCode)}/dashboard`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!cancelled) setWsConnected(true);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          switch (msg.type) {
            case 'PING':
              ws.send(JSON.stringify({ type: 'PONG', ts: Date.now() / 1000 }));
              break;
            case 'STATE':
              setSession(msg.state);
              break;
            case 'PHONES':
              setSession((prev) =>
                prev
                  ? {
                      ...prev,
                      phones: msg.phones,
                      all_phones_ready: msg.all_phones_ready,
                    }
                  : prev
              );
              break;
            case 'WATCH_HR':
              setSession((prev) =>
                prev
                  ? {
                      ...prev,
                      watch: { ...prev.watch, connected: true, bpm: msg.bpm },
                    }
                  : prev
              );
              break;
            case 'START_COUNTDOWN':
              runLocalCountdown(Number(msg.countdown_sec || 3));
              break;
            case 'SET_CANCELLED':
              if (countdownTimerRef.current) {
                window.clearInterval(countdownTimerRef.current);
                countdownTimerRef.current = null;
              }
              setCountdownRemaining(null);
              pushToast(msg.reason || 'Set cancelled (stopped within countdown + 1s).', 'error');
              break;
            case 'JOB_STARTED':
              setSelectedSetNumber(Number(msg.set_number || 1));
              navigate('/result');
              break;
            case 'JOB_PROGRESS':
              setSession((prev) => {
                if (!prev) return prev;
                const key = String(msg.set_number);
                const cur = prev.sets[key] || {
                  set_number: msg.set_number,
                  is_golden: false,
                  status: 'analyzing',
                  progress_steps: [],
                  video_urls: {},
                  created_at: Date.now() / 1000,
                };
                return {
                  ...prev,
                  sets: {
                    ...prev.sets,
                    [key]: { ...cur, progress_steps: msg.progress_steps || [] },
                  },
                };
              });
              break;
            case 'CV_READY':
              setSession((prev) => {
                if (!prev) return prev;
                const key = String(msg.set_number);
                const cur = prev.sets[key];
                if (!cur) return prev;
                return {
                  ...prev,
                  sets: {
                    ...prev.sets,
                    [key]: {
                      ...cur,
                      video_urls: msg.video_urls,
                      cv_full_url: msg.cv_full_url,
                      telemetry: msg.telemetry,
                    },
                  },
                };
              });
              break;
            case 'JOB_COMPLETE':
              setSelectedSetNumber(Number(msg.set_number));
              setSession((prev) =>
                prev
                  ? {
                      ...prev,
                      capture_state: 'idle',
                      sets: {
                        ...prev.sets,
                        [String(msg.set_number)]: msg.set_result,
                      },
                    }
                  : prev
              );
              break;
            case 'JOB_ERROR':
              pushToast(msg.error || 'Set analysis encountered an error.', 'error');
              break;
            default:
              break;
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connect, 2200);
        }
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, [roomCode, isCamRoute, navigate, pushToast, runLocalCountdown]);

  const updatePlan = useCallback(
    async (plan: WorkoutPlanRow[], liftOverride?: LiftOverride) => {
      try {
        const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/plan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            athlete_name: athleteName,
            plan,
            ...(liftOverride ? { lift_override: liftOverride } : {}),
          }),
        });
        if (res.ok) {
          setSession(await res.json());
        } else {
          pushToast('Could not save workout plan — check server connection.', 'error');
        }
      } catch {
        pushToast('Network error saving workout plan.', 'error');
      }
    },
    [roomCode, athleteName, pushToast]
  );

  const setLiftOverride = useCallback(
    async (lift: LiftOverride) => {
      try {
        const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/plan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lift_override: lift }),
        });
        if (res.ok) {
          setSession(await res.json());
        } else {
          pushToast('Could not update lift mode.', 'error');
        }
      } catch {
        pushToast('Network error updating lift mode.', 'error');
      }
    },
    [roomCode, pushToast]
  );

  const startSet = useCallback(async () => {
    setRestRemainingSec(0);
    try {
      const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countdown_sec: 3 }),
      });
      if (!res.ok) {
        pushToast('Failed to start set countdown.', 'error');
      }
    } catch {
      pushToast('Network error starting set countdown.', 'error');
    }
  }, [roomCode, pushToast]);

  const stopSet = useCallback(async () => {
    try {
      const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/stop`, {
        method: 'POST',
      });
      if (!res.ok) {
        pushToast('Failed to stop recording.', 'error');
      }
    } catch {
      pushToast('Network error stopping recording.', 'error');
    }
  }, [roomCode, pushToast]);

  const analyzeNow = useCallback(
    async (setNum?: number) => {
      try {
        const q = setNum ? `?set_number=${setNum}` : '';
        const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/analyze${q}`, {
          method: 'POST',
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          pushToast(err.detail || 'No uploaded clips ready to analyze.', 'error');
        }
      } catch {
        pushToast('Network error triggering analysis.', 'error');
      }
    },
    [roomCode, pushToast]
  );

  const loadGoldenSet = useCallback(
    async (goldenId: 1 | 2) => {
      try {
        const res = await fetch(
          `/api/demo/load?room=${encodeURIComponent(roomCode)}&set=${goldenId}`,
          { method: 'POST' }
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          pushToast(err.detail || `Failed to load Golden Set ${goldenId}.`, 'error');
        }
      } catch {
        pushToast(`Network error loading Golden Set ${goldenId}.`, 'error');
      }
    },
    [roomCode, pushToast]
  );

  const clearRoom = useCallback(async () => {
    try {
      const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/clear`, {
        method: 'POST',
      });
      if (res.ok) {
        const data = await res.json();
        setSession(data.state);
        setRestRemainingSec(0);
        navigate('/workout');
      } else {
        pushToast('Could not clear room session.', 'error');
      }
    } catch {
      pushToast('Network error clearing room session.', 'error');
    }
  }, [roomCode, navigate, pushToast]);

  const advanceNextSet = useCallback(async () => {
    const restSec = session?.plan_target?.rest_sec || 90;
    try {
      const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/advance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setSession(await res.json());
        setRestRemainingSec(restSec);
        navigate('/record');
      } else {
        pushToast('Could not advance to next set.', 'error');
      }
    } catch {
      pushToast('Network error advancing to next set.', 'error');
    }
  }, [roomCode, session, navigate, pushToast]);

  const startRestTimer = useCallback((sec: number) => setRestRemainingSec(sec), []);
  const skipRestTimer = useCallback(() => setRestRemainingSec(0), []);
  const addRestSeconds = useCallback(
    (sec: number) => setRestRemainingSec((prev) => Math.max(0, prev + sec)),
    []
  );

  // Loosely-coupled Tier 3 Optional IoT Pod bridge (graceful non-blocking fallback!)
  const connectIoTPod = useCallback(async () => {
    const nav = navigator as any;
    if (!nav.serial && !nav.bluetooth) {
      pushToast('IoT unavailable — continuing with manual dashboard controls.', 'warning');
      return;
    }
    try {
      if (nav.serial) {
        const port = await nav.serial.requestPort();
        await port.open({ baudRate: 115200 });
        setIotConnected(true);
        pushToast('IoT Thermal Pod connected via Web Serial.', 'info');
      } else {
        throw new Error('No serial port');
      }
    } catch {
      setIotConnected(false);
      pushToast('IoT unavailable — continuing with manual dashboard controls.', 'warning');
    }
  }, [pushToast]);

  // Loosely-coupled Tier 2 Optional Wear OS check (graceful fallback to ntfy.sh)
  const checkWearOSStatus = useCallback(() => {
    if (session?.watch?.connected) {
      pushToast(`Wear OS connected (${session.watch.bpm || '--'} BPM live).`, 'info');
    } else {
      const fallbackChannel = config?.watch_alerts_enabled
        ? 'falling back to ntfy.sh watch cues.'
        : 'ntfy.sh unset (Watch alerts off).';
      pushToast(`Wear OS unavailable — ${fallbackChannel}`, 'warning');
    }
  }, [session, config, pushToast]);

  return (
    <SessionContext.Provider
      value={{
        roomCode,
        setRoomCode,
        athleteName,
        setAthleteName,
        wsConnected,
        config,
        session,
        selectedSetNumber,
        setSelectedSetNumber,
        restRemainingSec,
        startRestTimer,
        skipRestTimer,
        addRestSeconds,
        countdownRemaining,
        iotConnected,
        toasts,
        pushToast,
        dismissToast,
        updatePlan,
        setLiftOverride,
        startSet,
        stopSet,
        analyzeNow,
        loadGoldenSet,
        clearRoom,
        advanceNextSet,
        connectIoTPod,
        checkWearOSStatus,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
};

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used inside SessionProvider');
  }
  return ctx;
}
