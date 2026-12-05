import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Loader2,
  Play,
  QrCode,
  Square,
  Timer,
  UploadCloud,
} from 'lucide-react';
import { useSession } from '../context/SessionContext';
import { CameraAngle } from '../types';
import { friendlyLiftName } from '../utils/trainerVoice';

function formatElapsed(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
}

export const RecordPage: React.FC = () => {
  const {
    session,
    countdownRemaining,
    restRemainingSec,
    skipRestTimer,
    addRestSeconds,
    startSet,
    stopSet,
    analyzeNow,
  } = useSession();

  const navigate = useNavigate();
  const [recElapsed, setRecElapsed] = useState(0);

  const setNum = session?.current_set_number || 1;
  const captureState = session?.capture_state || 'idle';
  const target = session?.plan_target;
  const isCountingDown = countdownRemaining !== null && countdownRemaining > 0;
  const isActivelyRecording = captureState === 'recording' && !isCountingDown;
  const isUploading = captureState === 'uploading';

  useEffect(() => {
    if (!isActivelyRecording) {
      setRecElapsed(0);
      return;
    }
    const startMs =
      session?.recording_started_at && session.recording_started_at > 0
        ? session.recording_started_at * 1000
        : Date.now();

    const id = window.setInterval(() => {
      const diff = Math.max(0, (Date.now() - startMs) / 1000);
      setRecElapsed(diff);
    }, 100);
    return () => window.clearInterval(id);
  }, [isActivelyRecording, session?.recording_started_at]);

  const uploadedAngles = session?.uploaded_angles || [];
  const expectedCount = session?.expected_angles?.length || 3;
  const readyCount = (['front', 'side', 'top'] as CameraAngle[]).filter(
    (a) => session?.phones?.[a]?.ready
  ).length;
  const allReady = session?.all_phones_ready ?? false;

  // Spacebar shortcut for hands-off gym/stage Start & Stop control
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.tagName === 'SELECT')) {
        return;
      }
      if (captureState === 'idle' && !isCountingDown) {
        e.preventDefault();
        startSet();
      } else if (isCountingDown || isActivelyRecording) {
        e.preventDefault();
        stopSet();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [captureState, isCountingDown, isActivelyRecording, startSet, stopSet]);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      {/* Plan Target Header */}
      <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-mono uppercase tracking-wider text-[#B8FF00]">
            {target
              ? `Exercise ${target.exercise_index} of ${target.total_exercises} · Set ${target.set_in_exercise} of ${target.total_sets}`
              : `Session Set ${setNum} · Free Capture`}
          </p>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white mt-1">
            {target
              ? `${target.exercise} · ${target.reps} reps @ ${target.weight}`
              : `Set ${setNum} · ${friendlyLiftName(session?.effective_lift)}`}
          </h1>
        </div>

        <button
          onClick={() => navigate('/summary')}
          className="px-3.5 py-2 rounded-xl bg-[#181E29] hover:bg-[#222B3B] border border-[#242D3D] text-xs font-semibold text-slate-300"
        >
          Finish Session →
        </button>
      </div>

      {/* Active Rest Timer Card (when coming from Next Set) */}
      {restRemainingSec > 0 && captureState === 'idle' && (
        <div className="rounded-2xl bg-[#131B24] border border-[#B8FF00]/40 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Timer className="w-7 h-7 text-[#B8FF00]" />
            <div>
              <p className="text-xs font-mono uppercase text-slate-400">Rest Timer Active</p>
              <p className="text-2xl font-mono font-extrabold tabular-nums text-white">
                {Math.floor(restRemainingSec / 60)}:
                {String(restRemainingSec % 60).padStart(2, '0')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => addRestSeconds(15)}
              className="px-3 py-1.5 rounded-lg bg-[#181E29] border border-[#242D3D] text-xs font-mono text-slate-200 hover:border-slate-400"
            >
              +15s
            </button>
            <button
              onClick={skipRestTimer}
              className="px-3.5 py-1.5 rounded-lg bg-[#B8FF00]/15 border border-[#B8FF00]/40 text-xs font-semibold text-[#B8FF00]"
            >
              Skip Rest
            </button>
          </div>
        </div>
      )}

      {/* Main Capture Stage (Readable from 2-3 meters away!) */}
      {isCountingDown ? (
        <div className="rounded-3xl bg-[#141A12] border-2 border-[#B8FF00] p-12 text-center space-y-6 shadow-[0_0_50px_rgba(184,255,0,0.2)]">
          <p className="text-sm font-mono uppercase tracking-widest text-[#B8FF00]">
            GET IN POSITION · SYNCING 3 CAMERAS
          </p>
          <div className="text-[120px] sm:text-[156px] leading-none font-mono font-black tabular-nums text-[#B8FF00]">
            {countdownRemaining}
          </div>
          <button
            onClick={stopSet}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-sm"
          >
            <Square className="w-4 h-4 fill-white" />
            <span>Cancel Set {setNum}</span>
          </button>
        </div>
      ) : isActivelyRecording ? (
        <div className="rounded-3xl bg-red-950/35 border-2 border-red-500 p-10 sm:p-14 text-center space-y-7 shadow-[0_0_60px_rgba(239,68,68,0.28)]">
          <div className="inline-flex items-center gap-2.5 px-4 py-1.5 rounded-full bg-red-500/20 border border-red-500 text-red-200 text-sm font-mono font-bold uppercase">
            <span className="w-3 h-3 rounded-full bg-red-500 animate-ping" />
            <span>Recording set {setNum}</span>
          </div>

          <div className="text-7xl sm:text-[112px] leading-none font-mono font-black tabular-nums text-white tracking-tight">
            {formatElapsed(recElapsed)}
          </div>

          <p className="text-xs font-mono text-red-200/80">
            FRONT (Master) · SIDE · TOP capturing @ 15 fps
          </p>

          <div className="space-y-3">
            <button
              onClick={stopSet}
              className="inline-flex items-center justify-center gap-3 px-10 py-5 rounded-2xl bg-red-600 hover:bg-red-500 text-white font-black text-xl shadow-lg transition-transform active:scale-[0.98]"
            >
              <Square className="w-6 h-6 fill-white" />
              <span>Stop set {setNum}</span>
            </button>
            <p className="text-xs font-mono text-red-200/70">
              Press <kbd className="px-1.5 py-0.5 rounded bg-red-950/70 border border-red-500/40 text-red-100">Space</kbd> to stop
            </p>
          </div>
        </div>
      ) : isUploading ? (
        <div className="rounded-3xl bg-[#11151C] border border-[#B8FF00]/50 p-8 sm:p-10 space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <UploadCloud className="w-7 h-7 text-[#B8FF00] animate-bounce" />
              <div>
                <h2 className="text-xl font-extrabold text-white">
                  Waiting for phone uploads · Set {setNum}
                </h2>
                <p className="text-xs text-slate-400">
                  Analysis starts automatically as soon as all connected cameras finish uploading.
                </p>
              </div>
            </div>

            <span className="px-3 py-1 rounded-full bg-[#181E29] font-mono text-xs text-[#B8FF00]">
              {uploadedAngles.length} / {expectedCount} uploaded
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            {(['front', 'side', 'top'] as CameraAngle[]).map((ang) => {
              const p = session?.phones?.[ang];
              const done = uploadedAngles.includes(ang) || p?.upload_status === 'uploaded';
              const hasErr = p?.upload_status === 'error';
              const pct = done ? 100 : p?.upload_progress || 0;
              return (
                <div
                  key={ang}
                  className={`p-4 rounded-xl border space-y-2.5 ${
                    done
                      ? 'bg-[#B8FF00]/10 border-[#B8FF00] text-[#B8FF00]'
                      : hasErr
                      ? 'bg-red-950/35 border-red-500/60 text-red-200'
                      : 'bg-[#090B0E] border-[#242D3D] text-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold uppercase text-sm">{ang} CAM</span>
                    {done ? (
                      <span className="inline-flex items-center gap-1 text-xs font-bold">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Uploaded</span>
                      </span>
                    ) : hasErr ? (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-red-300">
                        <AlertTriangle className="w-4 h-4" />
                        <span>Failed</span>
                      </span>
                    ) : p?.connected ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-200">
                        <Loader2 className="w-4 h-4 animate-spin text-[#B8FF00]" />
                        <span>{pct}%</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs opacity-60">
                        <Circle className="w-3.5 h-3.5" />
                        <span>Offline</span>
                      </span>
                    )}
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[#181E29] overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${
                        hasErr ? 'bg-red-500' : 'bg-[#B8FF00]'
                      }`}
                      style={{ width: `${hasErr ? 100 : pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end pt-2">
            <button
              disabled={uploadedAngles.length === 0}
              onClick={() => analyzeNow(setNum)}
              className={`px-5 py-2.5 rounded-xl font-mono text-xs font-bold border transition-colors ${
                uploadedAngles.length > 0
                  ? 'bg-[#B8FF00] text-black border-[#B8FF00] hover:bg-[#a6e600]'
                  : 'bg-[#181E29] text-slate-500 border-[#242D3D] cursor-not-allowed'
              }`}
            >
              Uploads {uploadedAngles.length}/3 · analyze now →
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-3xl bg-[#11151C] border border-[#242D3D] p-8 sm:p-12 text-center space-y-6">
          {/* Glanceable Camera Readiness Strip */}
          <div
            className={`rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left ${
              allReady
                ? 'bg-[#121A14] border-[#B8FF00]/40'
                : 'bg-amber-950/25 border-amber-500/40'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span className={`font-bold ${allReady ? 'text-[#B8FF00]' : 'text-amber-300'}`}>
                {allReady ? '3/3 CAMERAS READY' : `${readyCount}/3 CAMERAS READY`}
              </span>
              {(['front', 'side', 'top'] as CameraAngle[]).map((ang) => {
                const p = session?.phones?.[ang];
                const ok = Boolean(p?.ready);
                const issue = !p?.connected
                  ? 'offline'
                  : !p?.camera_on
                  ? 'cam off'
                  : ang === 'front'
                  ? 'rotate portrait'
                  : 'rotate landscape';
                return (
                  <span
                    key={ang}
                    className={`px-2 py-0.5 rounded-full border uppercase text-[11px] ${
                      ok
                        ? 'bg-[#B8FF00]/15 border-[#B8FF00]/40 text-[#B8FF00]'
                        : 'bg-[#090B0E] border-amber-500/30 text-amber-200'
                    }`}
                  >
                    {ang} {ok ? '✓' : `· ${issue}`}
                  </span>
                );
              })}
            </div>
            {!allReady && (
              <button
                onClick={() => navigate('/pair')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181E29] hover:bg-[#222B3B] border border-amber-500/40 text-xs font-semibold text-amber-200"
              >
                <QrCode className="w-3.5 h-3.5" />
                <span>Pair / Fix Cameras</span>
              </button>
            )}
          </div>

          <p className="text-xs font-mono uppercase tracking-widest text-slate-400">
            3-SECOND SYNCED COUNTDOWN ACROSS LAPTOP + 3 PHONES
          </p>

          <div className="space-y-3">
            <button
              onClick={startSet}
              className="inline-flex items-center justify-center gap-3.5 px-12 py-6 rounded-2xl bg-[#B8FF00] hover:bg-[#a6e600] text-black font-black text-2xl shadow-[0_0_35px_rgba(184,255,0,0.3)] transition-transform active:scale-[0.98]"
            >
              <Play className="w-7 h-7 fill-black" />
              <span>Start set {setNum}</span>
            </button>
            <p className="text-xs font-mono text-slate-400">
              or press <kbd className="px-1.5 py-0.5 rounded bg-[#181E29] border border-[#242D3D] text-slate-200">Space</kbd> to start
            </p>
          </div>

          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Gives you a 3–2–1 countdown to get into position before Rep 1 begins.
          </p>
        </div>
      )}
    </div>
  );
};
