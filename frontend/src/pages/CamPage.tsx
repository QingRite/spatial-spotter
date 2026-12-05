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
  const requiresPortrait = angle === 'front';
  const preferUltraWide = angle === 'front' || angle === 'side';

  const checkMatchesRequired = useCallback(
    () =>
      requiresPortrait
        ? window.innerHeight >= window.innerWidth
        : window.innerWidth >= window.innerHeight,
    [requiresPortrait]
  );

  const [wsConnected, setWsConnected] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [isOrientationOk, setIsOrientationOk] = useState<boolean>(checkMatchesRequired);
  const [gravityHint, setGravityHint] = useState<boolean>(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [recordingSet, setRecordingSet] = useState<number | null>(null);
  const [recSec, setRecSec] = useState<number>(0);
  const [uploadState, setUploadState] = useState<
    'idle' | 'uploading' | 'uploaded' | 'cancelled' | 'error'
  >('idle');
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [rearDevices, setRearDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceIdx, setActiveDeviceIdx] = useState<number>(0);
  const [lensLabel, setLensLabel] = useState<string>('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const activeSetRef = useRef<number>(1);
  const cancelledRef = useRef<boolean>(false);
  const countdownTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<any>(null);
  const statusRef = useRef({ cameraOn: false, isLandscape: true, recording: false });
  const startCountdownRef = useRef<(setNum: number, sec: number) => void>(() => {});
  const stopOrCancelRef = useRef<(isCancelled: boolean) => void>(() => {});

  useEffect(() => {
    statusRef.current = {
      cameraOn,
      isLandscape: isOrientationOk,
      recording: recordingSet !== null,
    };
  }, [cameraOn, isOrientationOk, recordingSet]);

  const sendStatus = useCallback((overrides: Record<string, any> = {}) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'STATUS',
        camera_on: statusRef.current.cameraOn,
        landscape: statusRef.current.isLandscape,
        recording: statusRef.current.recording,
        ...overrides,
      })
    );
  }, []);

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

  // Portrait (front/side) & Landscape (top) + Gravity Sensor Auto-Rotate Lock Detection
  useEffect(() => {
    const checkOrientation = () => {
      setIsOrientationOk(checkMatchesRequired());
    };

    const onDeviceMotion = (e: DeviceMotionEvent) => {
      const acc = e.accelerationIncludingGravity;
      if (!acc || acc.x === null || acc.y === null) return;
      if (requiresPortrait) {
        const physicallyPortrait = Math.abs(acc.y) > Math.abs(acc.x) + 2.0;
        const viewportLandscape = window.innerWidth > window.innerHeight;
        setGravityHint(physicallyPortrait && viewportLandscape);
      } else {
        const physicallyLandscape = Math.abs(acc.x) > Math.abs(acc.y) + 2.0;
        const viewportPortrait = window.innerWidth < window.innerHeight;
        setGravityHint(physicallyLandscape && viewportPortrait);
      }
    };

    checkOrientation();
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    window.addEventListener('devicemotion', onDeviceMotion);
    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
      window.removeEventListener('devicemotion', onDeviceMotion);
    };
  }, [checkMatchesRequired, requiresPortrait]);

  // Push status updates whenever camera or orientation changes
  useEffect(() => {
    sendStatus();
  }, [cameraOn, isOrientationOk, sendStatus]);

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

  useEffect(() => {
    startCountdownRef.current = handleStartCountdown;
  }, [handleStartCountdown]);

  useEffect(() => {
    stopOrCancelRef.current = handleStopOrCancel;
  }, [handleStopOrCancel]);

  // Phone WebSocket lifecycle + hidden-tab reconnect (stable: only reconnects on room/angle change)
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
            landscape: checkMatchesRequired(),
            recording: statusRef.current.recording,
          })
        );
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'PING') {
            ws.send(JSON.stringify({ type: 'PONG', ts: Date.now() / 1000 }));
          } else if (msg.type === 'START_COUNTDOWN') {
            startCountdownRef.current(Number(msg.set_number || 1), Number(msg.countdown_sec || 3));
          } else if (msg.type === 'STOP_RECORDING') {
            stopOrCancelRef.current(false);
          } else if (msg.type === 'SET_CANCELLED') {
            stopOrCancelRef.current(true);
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
  }, [room, angle, requestWakeLock]);

  const applyUltraWideZoomIfSupported = useCallback(async (stream: MediaStream): Promise<boolean> => {
    try {
      const track = stream.getVideoTracks()[0];
      if (!track || typeof track.getCapabilities !== 'function') return false;
      const caps = track.getCapabilities() as any;
      if (caps?.zoom && typeof caps.zoom.min === 'number' && caps.zoom.min < 1.0) {
        await track.applyConstraints({
          advanced: [{ zoom: caps.zoom.min } as any],
        });
        setLensLabel(`${caps.zoom.min.toFixed(1)}× Wide`);
        return true;
      }
    } catch {
      // Fall back to device enumeration if logical zoom isn't exposed
    }
    return false;
  }, []);

  const openRearStream = useCallback(
    async (deviceId?: string) => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: requiresPortrait ? 480 : 854 },
        height: { ideal: requiresPortrait ? 640 : 480 },
        frameRate: { ideal: 15, max: 30 },
        ...(deviceId
          ? { deviceId: { exact: deviceId } }
          : { facingMode: { ideal: 'environment' } }),
      };
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: videoConstraints,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      return stream;
    },
    [requiresPortrait]
  );

  const enableCamera = async () => {
    setCamError(null);
    // Request iOS 13+ Safari gravity-sensor permission inside user gesture
    try {
      const DME = (window as any).DeviceMotionEvent;
      if (DME && typeof DME.requestPermission === 'function') {
        await DME.requestPermission();
      }
    } catch {
      // Non-fatal if user denies motion permission
    }
    try {
      let stream = await openRearStream();
      let usedZoomWide = false;
      if (preferUltraWide) {
        usedZoomWide = await applyUltraWideZoomIfSupported(stream);
      }

      // Enumerate rear cameras so Pixel 7 / Android phones can pick ultrawide lens or cycle lenses
      if (navigator.mediaDevices.enumerateDevices) {
        const allDevs = await navigator.mediaDevices.enumerateDevices();
        const videos = allDevs.filter((d) => d.kind === 'videoinput');
        const rears = videos.filter((d) => !/front|user/i.test(d.label));
        const list = rears.length > 0 ? rears : videos;
        setRearDevices(list);

        if (preferUltraWide && !usedZoomWide && list.length > 1) {
          const uwIdx = list.findIndex((d) => /ultra|0\.5|0\.6|0\.7|wide/i.test(d.label));
          const targetIdx = uwIdx >= 0 ? uwIdx : list.length - 1;
          if (targetIdx >= 0 && list[targetIdx].deviceId) {
            stream = await openRearStream(list[targetIdx].deviceId);
            setActiveDeviceIdx(targetIdx);
            setLensLabel(list[targetIdx].label || 'Wide');
          }
        } else if (!usedZoomWide && list.length > 0) {
          const curId = stream.getVideoTracks()[0]?.getSettings()?.deviceId;
          const idx = Math.max(0, list.findIndex((d) => d.deviceId === curId));
          setActiveDeviceIdx(idx);
          setLensLabel(idx === 0 ? 'Main' : `Lens ${idx + 1}`);
        }
      }

      setCameraOn(true);
      await requestWakeLock();
      sendStatus({ camera_on: true, landscape: checkMatchesRequired() });
    } catch (err: any) {
      setCamError(
        err?.message ||
          'Camera permission denied or HTTPS required. Open over Cloud Run HTTPS or localhost.'
      );
    }
  };

  const switchRearLens = async () => {
    if (rearDevices.length <= 1 || recordingSet !== null) return;
    const nextIdx = (activeDeviceIdx + 1) % rearDevices.length;
    try {
      const stream = await openRearStream(rearDevices[nextIdx].deviceId);
      setActiveDeviceIdx(nextIdx);
      const zoomed = preferUltraWide ? await applyUltraWideZoomIfSupported(stream) : false;
      if (!zoomed) {
        setLensLabel(`Lens ${nextIdx + 1}/${rearDevices.length}`);
      }
    } catch {
      // Keep current stream if switch fails
    }
  };

  return (
    <div className="fixed inset-0 bg-black text-white overflow-hidden select-none flex flex-col">
      {/* Live Camera Preview (object-contain shows true uncropped sensor FOV) */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className="absolute inset-0 w-full h-full object-contain bg-black"
      />

      {/* Top Overlay Bar (safe-area aware for landscape notch/Dynamic Island) */}
      <div
        className="relative z-20 flex items-center justify-between gap-2 pb-3 bg-gradient-to-b from-black/85 to-transparent"
        style={{
          paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="px-3.5 py-1 rounded-lg bg-[#B8FF00] text-black font-mono font-black text-base uppercase tracking-wider">
            {angle}
          </span>
          <span className="px-2.5 py-1 rounded-md bg-black/70 border border-white/15 font-mono text-xs">
            ROOM {room}
          </span>
          {cameraOn && rearDevices.length > 1 && recordingSet === null && (
            <button
              onClick={switchRearLens}
              className="min-h-[40px] px-3 py-2 rounded-lg bg-black/80 border border-[#B8FF00]/60 text-[#B8FF00] font-mono text-xs font-bold active:scale-[0.98]"
              title="Cycle rear camera lenses (e.g., Pixel 7 0.7× ultrawide vs main)"
            >
              {lensLabel || 'Switch Lens'} ↻
            </button>
          )}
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

      {/* Orientation Warning Banner (Portrait for Front/Side · Landscape for Top) */}
      {cameraOn && !isOrientationOk && (
        <div className="relative z-20 mx-4 mt-2 px-4 py-3 rounded-xl bg-amber-400 text-black font-bold text-sm flex items-center justify-center gap-2.5 shadow-lg">
          <RotateCw className="w-5 h-5 shrink-0" />
          <span>
            {requiresPortrait
              ? gravityHint
                ? 'Phone is upright, but screen auto-rotate is locked! Unlock system Auto-Rotate.'
                : 'Rotate phone upright into PORTRAIT mode to unlock session start.'
              : gravityHint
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
              {requiresPortrait
                ? 'Streams 480×640 (portrait · wide-angle lens) @ 15 fps. Keep phone upright in portrait.'
                : preferUltraWide
                ? 'Streams 854×480 (landscape · wide-angle lens) @ 15 fps. Keep phone sideways in landscape.'
                : 'Streams 854×480 (landscape) @ 15 fps on laptop trigger. Keep phone sideways in landscape.'}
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
        ) : uploadState === 'error' ? (
          <div className="px-4 py-2.5 rounded-xl bg-red-950/90 border border-red-500 text-red-200 font-mono text-xs inline-flex items-center gap-2 backdrop-blur-md">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Upload failed — check connection &amp; retry next set</span>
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
