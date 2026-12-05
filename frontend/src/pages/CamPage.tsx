import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  RotateCw,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { playGymBeep } from '../context/SessionContext';
import { CameraAngle } from '../types';

function pickSupportedMimeType(): { mimeType: string; ext: string } {
  const candidates = [
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
    { mimeType: 'video/mp4', ext: 'mp4' },
  ];
  if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported) {
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mimeType)) {
        return c;
      }
    }
  }
  return { mimeType: '', ext: 'webm' };
}

export const CamPage: React.FC = () => {
  const [params] = useSearchParams();
  const room = (params.get('room') || 'RACK01').trim().toUpperCase();
  const rawAngle = (params.get('angle') || 'front').trim().toLowerCase();
  const angle: CameraAngle =
    rawAngle === 'side' || rawAngle === 'top' ? rawAngle : 'front';

  const [wsConnected, setWsConnected] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [isLandscape, setIsLandscape] = useState<boolean>(
    () => window.innerWidth >= window.innerHeight
  );
  const [gravityHint, setGravityHint] = useState<boolean>(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [recordingSet, setRecordingSet] = useState<number | null>(null);
  const [recSec, setRecSec] = useState<number>(0);
  const [uploadState, setUploadState] = useState<
    'idle' | 'uploading' | 'uploaded' | 'cancelled' | 'error'
  >('idle');
  const [uploadPct, setUploadPct] = useState<number>(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const activeSetRef = useRef<number>(1);
  const cancelledRef = useRef<boolean>(false);
  const countdownTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<any>(null);

  const sendStatus = useCallback(
    (overrides: Record<string, any> = {}) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'STATUS',
          camera_on: cameraOn,
          landscape: isLandscape,
          recording: recordingSet !== null,
          ...overrides,
        })
      );
    },
    [cameraOn, isLandscape, recordingSet]
  );

  // Screen Wake Lock
  const requestWakeLock = useCallback(async () => {
    try {
      const nav = navigator as any;
      if (nav.wakeLock) {
        wakeLockRef.current = await nav.wakeLock.request('screen');
      }
    } catch {
      // Ignore if battery saver blocks wake lock
    }
  }, []);

  // Landscape + Gravity Sensor Auto-Rotate Lock Detection
  useEffect(() => {
    const checkOrientation = () => {
      const wide = window.innerWidth >= window.innerHeight;
      setIsLandscape(wide);
    };

    const onDeviceMotion = (e: DeviceMotionEvent) => {
      const acc = e.accelerationIncludingGravity;
      if (!acc || acc.x === null || acc.y === null) return;
      const physicallyLandscape = Math.abs(acc.x) > Math.abs(acc.y) + 2.0;
      const viewportPortrait = window.innerWidth < window.innerHeight;
      setGravityHint(physicallyLandscape && viewportPortrait);
    };

    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    window.addEventListener('devicemotion', onDeviceMotion);
    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
      window.removeEventListener('devicemotion', onDeviceMotion);
    };
  }, []);

  // Push status updates whenever camera or orientation changes
  useEffect(() => {
    sendStatus();
  }, [cameraOn, isLandscape, sendStatus]);

  // Recording elapsed timer
  useEffect(() => {
    if (recordingSet === null) {
      setRecSec(0);
      return;
    }
    const t0 = Date.now();
    const id = window.setInterval(() => {
      setRecSec(Math.floor((Date.now() - t0) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [recordingSet]);

  const uploadBlob = useCallback(
    (blob: Blob, ext: string, setNum: number) => {
      setUploadState('uploading');
      setUploadPct(0);
      sendStatus({ recording: false, upload_status: 'uploading', upload_progress: 0 });

      const formData = new FormData();
      formData.append('file', blob, `${angle}_set_${setNum}.${ext}`);

      const xhr = new XMLHttpRequest();
      xhr.open(
        'POST',
        `/api/upload/${encodeURIComponent(room)}/${angle}?set_number=${setNum}`,
        true
      );

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.round((ev.loaded / ev.total) * 100);
          setUploadPct(pct);
          sendStatus({ upload_status: 'uploading', upload_progress: pct });
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          setUploadPct(100);
          setUploadState('uploaded');
          sendStatus({ upload_status: 'uploaded', upload_progress: 100 });
        } else {
          setUploadState('error');
          sendStatus({ upload_status: 'error' });
        }
      };

      xhr.onerror = () => {
        setUploadState('error');
        sendStatus({ upload_status: 'error' });
      };

      xhr.send(formData);
    },
    [angle, room, sendStatus]
  );

  const beginMediaRecording = useCallback(
    (setNum: number) => {
      const stream = streamRef.current;
      if (!stream) return;

      cancelledRef.current = false;
      chunksRef.current = [];
      activeSetRef.current = setNum;

      const { mimeType, ext } = pickSupportedMimeType();
      const options: MediaRecorderOptions = {
        videoBitsPerSecond: 1_500_000, // 1.5 Mbps target
      };
      if (mimeType) {
        options.mimeType = mimeType;
      }

      const recorder = new MediaRecorder(stream, options);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        setRecordingSet(null);
        if (cancelledRef.current) {
          chunksRef.current = [];
          setUploadState('cancelled');
          return;
        }
        const finalBlob = new Blob(chunksRef.current, {
          type: mimeType || 'video/webm',
        });
        if (finalBlob.size > 0) {
          uploadBlob(finalBlob, ext, activeSetRef.current);
        }
      };

      recorder.start(250);
      setRecordingSet(setNum);
      setUploadState('idle');
      sendStatus({ recording: true, upload_status: 'idle', upload_progress: 0 });
    },
    [sendStatus, uploadBlob]
  );

  const handleStartCountdown = useCallback(
    (setNum: number, sec: number) => {
      if (countdownTimerRef.current) {
        window.clearInterval(countdownTimerRef.current);
      }
      cancelledRef.current = false;
      setUploadState('idle');
      let rem = sec;
      setCountdown(rem);
      playGymBeep(660, 100);

      countdownTimerRef.current = window.setInterval(() => {
        rem -= 1;
        if (rem > 0) {
          setCountdown(rem);
          playGymBeep(660, 100);
        } else {
          if (countdownTimerRef.current) {
            window.clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
          }
          setCountdown(null);
          playGymBeep(1180, 220);
          beginMediaRecording(setNum);
        }
      }, 1000);
    },
    [beginMediaRecording]
  );

  const handleStopOrCancel = useCallback((isCancelled: boolean) => {
    cancelledRef.current = isCancelled;
    if (countdownTimerRef.current) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdown(null);
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    } else {
      setRecordingSet(null);
      if (isCancelled) setUploadState('cancelled');
    }
  }, []);

  // Phone WebSocket lifecycle + hidden-tab reconnect
  useEffect(() => {
    let disposed = false;
    let retryId: number | null = null;

    const connectWs = () => {
      if (disposed || document.hidden) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/${encodeURIComponent(room)}/${angle}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        ws.send(
          JSON.stringify({
            type: 'STATUS',
            camera_on: Boolean(streamRef.current),
            landscape: window.innerWidth >= window.innerHeight,
            recording: false,
          })
        );
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'PING') {
            ws.send(JSON.stringify({ type: 'PONG', ts: Date.now() / 1000 }));
          } else if (msg.type === 'START_COUNTDOWN') {
            handleStartCountdown(Number(msg.set_number || 1), Number(msg.countdown_sec || 3));
          } else if (msg.type === 'STOP_RECORDING') {
            handleStopOrCancel(false);
          } else if (msg.type === 'SET_CANCELLED') {
            handleStopOrCancel(true);
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!disposed && !document.hidden) {
          retryId = window.setTimeout(connectWs, 2000);
        }
      };
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        wsRef.current?.close();
      } else {
        requestWakeLock();
        connectWs();
      }
    };

    connectWs();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (retryId) window.clearTimeout(retryId);
      wsRef.current?.close();
    };
  }, [room, angle, handleStartCountdown, handleStopOrCancel, requestWakeLock]);

  const enableCamera = async () => {
    setCamError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 854 },
          height: { ideal: 480 },
          frameRate: { ideal: 15, max: 30 },
        },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraOn(true);
      await requestWakeLock();
      sendStatus({ camera_on: true, landscape: window.innerWidth >= window.innerHeight });
    } catch (err: any) {
      setCamError(
        err?.message ||
          'Camera permission denied or HTTPS required. Open over Cloud Run HTTPS or localhost.'
      );
    }
  };

  return (
    <div className="fixed inset-0 bg-black text-white overflow-hidden select-none flex flex-col">
      {/* Live Camera Preview */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className="absolute inset-0 w-full h-full object-cover"
      />

      {/* Top Overlay Bar */}
      <div className="relative z-20 flex items-center justify-between px-4 py-3 bg-gradient-to-b from-black/85 to-transparent">
        <div className="flex items-center gap-2.5">
          <span className="px-3.5 py-1 rounded-lg bg-[#B8FF00] text-black font-mono font-black text-base uppercase tracking-wider">
            {angle}
          </span>
          <span className="px-2.5 py-1 rounded-md bg-black/70 border border-white/15 font-mono text-xs">
            ROOM {room}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {recordingSet !== null && (
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-600 text-white font-mono font-bold text-sm">
              <span className="w-2.5 h-2.5 rounded-full bg-white animate-ping" />
              <span>
                REC {String(Math.floor(recSec / 60)).padStart(2, '0')}:
                {String(recSec % 60).padStart(2, '0')}
              </span>
            </span>
          )}

          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono border ${
              wsConnected
                ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-300'
                : 'bg-red-950/80 border-red-500/50 text-red-300'
            }`}
          >
            {wsConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            <span>{wsConnected ? 'SYNCED' : 'RECONNECTING'}</span>
          </span>
        </div>
      </div>

      {/* Landscape Orientation Warning Banner */}
      {cameraOn && !isLandscape && (
        <div className="relative z-20 mx-4 mt-2 px-4 py-3 rounded-xl bg-amber-400 text-black font-bold text-sm flex items-center justify-center gap-2.5 shadow-lg">
          <RotateCw className="w-5 h-5 shrink-0 animate-spin" />
          <span>
            {gravityHint
              ? 'Phone is sideways, but screen auto-rotate is locked! Unlock system Auto-Rotate.'
              : 'Rotate phone sideways into LANDSCAPE mode to unlock session start.'}
          </span>
        </div>
      )}

      {/* Center Stage: Enable Camera / 3-2-1 Countdown / Upload Progress */}
      <div className="relative z-20 flex-1 flex items-center justify-center p-4">
        {!cameraOn ? (
          <div className="max-w-sm w-full rounded-2xl bg-[#11151C]/95 border border-[#242D3D] p-6 text-center space-y-4 backdrop-blur-md">
            <div className="w-12 h-12 rounded-2xl bg-[#B8FF00]/15 border border-[#B8FF00]/40 flex items-center justify-center mx-auto">
              <Camera className="w-6 h-6 text-[#B8FF00]" />
            </div>
            <h1 className="text-xl font-extrabold">
              {angle.toUpperCase()} Camera Station
            </h1>
            <p className="text-xs text-slate-400">
              Streams 854×480 @ 15 fps on laptop trigger. Keep this tab open in landscape.
            </p>
            {camError && (
              <div className="p-3 rounded-xl bg-red-950/80 border border-red-500/50 text-xs text-red-200 flex items-start gap-2 text-left">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{camError}</span>
              </div>
            )}
            <button
              onClick={enableCamera}
              className="w-full py-3.5 rounded-xl bg-[#B8FF00] text-black font-extrabold text-sm"
            >
              Enable Rear Camera
            </button>
          </div>
        ) : countdown !== null ? (
          <div className="text-[140px] leading-none font-mono font-black text-[#B8FF00] drop-shadow-[0_4px_30px_rgba(0,0,0,0.9)]">
            {countdown}
          </div>
        ) : uploadState === 'uploading' ? (
          <div className="w-72 rounded-2xl bg-black/85 border border-[#B8FF00]/50 p-5 text-center space-y-3 backdrop-blur-md">
            <p className="text-xs font-mono uppercase text-[#B8FF00]">
              Uploading clip · {uploadPct}%
            </p>
            <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-[#B8FF00] transition-all duration-150"
                style={{ width: `${uploadPct}%` }}
              />
            </div>
          </div>
        ) : uploadState === 'uploaded' ? (
          <div className="px-5 py-3 rounded-2xl bg-black/80 border border-[#B8FF00] text-[#B8FF00] font-mono text-sm font-bold inline-flex items-center gap-2 backdrop-blur-md">
            <CheckCircle2 className="w-5 h-5" />
            <span>Clip uploaded · Ready for next set</span>
          </div>
        ) : uploadState === 'cancelled' ? (
          <div className="px-4 py-2.5 rounded-xl bg-red-950/85 border border-red-500 text-red-200 font-mono text-xs">
            Set cancelled — standing by
          </div>
        ) : null}
      </div>

      {/* Subtle Framing Crosshair Guide */}
      {cameraOn && (
        <div className="pointer-events-none absolute inset-6 border border-white/15 rounded-2xl z-10" />
      )}
    </div>
  );
};
