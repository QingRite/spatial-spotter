import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Flag,
  Loader2,
  MessageSquare,
  Mic,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Watch,
} from 'lucide-react';
import { Pose3DViewer } from '../components/Pose3DViewer';
import { useSession } from '../context/SessionContext';
import { CameraAngle, FaultFinding, SetResultEntry } from '../types';
import {
  formatFindingForTrainer,
  formatMissedFaultForTrainer,
  formatSafetySummaryForTrainer,
  friendlyLiftName,
  humanizeTrainerText,
} from '../utils/trainerVoice';

export const ResultPage: React.FC = () => {
  const {
    roomCode,
    session,
    selectedSetNumber,
    setSelectedSetNumber,
    advanceNextSet,
    analyzeNow,
    loadGoldenSet,
    pushToast,
  } = useSession();

  const navigate = useNavigate();

  const setsMap = session?.sets || {};
  const setKeys = Object.keys(setsMap)
    .map(Number)
    .sort((a, b) => a - b);

  const activeKey = setsMap[String(selectedSetNumber)]
    ? selectedSetNumber
    : setKeys[setKeys.length - 1] || session?.current_set_number || 1;

  const entry: SetResultEntry | undefined = setsMap[String(activeKey)];
  const analysis = entry?.analysis;
  const telemetry = entry?.telemetry;
  const isError = entry?.status === 'error';
  const isAnalyzing = !entry || entry.status === 'analyzing';

  // Master clock + 2 secondary synced <video> refs
  const frontVidRef = useRef<HTMLVideoElement | null>(null);
  const sideVidRef = useRef<HTMLVideoElement | null>(null);
  const topVidRef = useRef<HTMLVideoElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [highlightedPlanes, setHighlightedPlanes] = useState<CameraAngle[]>([]);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'videos' | 'proof' | '3d'>('videos');
  const [rulesOpen, setRulesOpen] = useState(false);

  // Voice / Text Spotter Q&A state
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [qaAnswer, setQaAnswer] = useState<string | null>(null);
  const [listening, setListening] = useState(false);

  useEffect(() => {
    setHighlightedPlanes([]);
    setSelectedFindingId(null);
    setQaAnswer(null);
    setCurrentTimeSec(0);
    setIsPlaying(false);
  }, [activeKey]);

  // Synchronize side & top videos onto front master clock
  const syncFollowersToTime = useCallback((t: number) => {
    [sideVidRef.current, topVidRef.current].forEach((vid) => {
      if (!vid) return;
      if (Math.abs(vid.currentTime - t) > 0.09) {
        try {
          vid.currentTime = t;
        } catch {
          // Ignore before metadata loaded
        }
      }
    });
  }, []);

  const seekAllVideos = useCallback(
    (targetSec: number, planes: CameraAngle[] = ['front', 'side', 'top']) => {
      const clamped = Math.max(0, targetSec);
      if (frontVidRef.current) {
        frontVidRef.current.pause();
        frontVidRef.current.currentTime = clamped;
      }
      if (sideVidRef.current) {
        sideVidRef.current.pause();
        sideVidRef.current.currentTime = clamped;
      }
      if (topVidRef.current) {
        topVidRef.current.pause();
        topVidRef.current.currentTime = clamped;
      }
      setIsPlaying(false);
      setCurrentTimeSec(clamped);
      setHighlightedPlanes(planes);
    },
    []
  );

  const toggleMasterPlay = useCallback(() => {
    const master = frontVidRef.current;
    if (!master) return;
    if (master.paused) {
      master.play().catch(() => {});
      sideVidRef.current?.play().catch(() => {});
      topVidRef.current?.play().catch(() => {});
      setIsPlaying(true);
    } else {
      master.pause();
      sideVidRef.current?.pause();
      topVidRef.current?.pause();
      setIsPlaying(false);
    }
  }, []);

  // Keyboard shortcuts for live gym/demo control: Space = Play/Pause, Left/Right = step 0.25s
  useEffect(() => {
    if (isAnalyzing || isError) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (activeTab === 'proof') setActiveTab('videos');
        toggleMasterPlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        const cur = frontVidRef.current?.currentTime ?? currentTimeSec;
        seekAllVideos(Math.max(0, cur - 0.25), highlightedPlanes);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        const cur = frontVidRef.current?.currentTime ?? currentTimeSec;
        const maxT = frontVidRef.current?.duration || durationSec || 12;
        seekAllVideos(Math.min(maxT, cur + 0.25), highlightedPlanes);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isAnalyzing,
    isError,
    activeTab,
    currentTimeSec,
    durationSec,
    highlightedPlanes,
    seekAllVideos,
    toggleMasterPlay,
  ]);

  const handleAskSpotter = async (e?: React.FormEvent, overrideQ?: string) => {
    if (e) e.preventDefault();
    const qText = (overrideQ ?? question).trim();
    if (!qText) return;
    setAsking(true);
    try {
      const res = await fetch(`/api/session/${encodeURIComponent(roomCode)}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ set_number: activeKey, question: qText }),
      });
      if (res.ok) {
        const data = await res.json();
        setQaAnswer(data.answer);
        if (typeof data.seek_sec === 'number') {
          setActiveTab('videos');
          seekAllVideos(data.seek_sec, data.planes || ['front', 'side', 'top']);
        }
      }
    } catch {
      pushToast('Could not query Spotter Q&A.', 'warning');
    } finally {
      setAsking(false);
    }
  };

  const toggleVoiceMic = () => {
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      pushToast('Browser SpeechRecognition unavailable — type your question instead.', 'warning');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (ev: any) => {
      const transcript = ev.results?.[0]?.[0]?.transcript || '';
      setQuestion(transcript);
      setListening(false);
      if (transcript) {
        handleAskSpotter(undefined, transcript);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  // Empty state if user navigates directly to /result with 0 sets
  if (setKeys.length === 0 && session?.capture_state !== 'analyzing') {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-5">
        <h1 className="text-2xl font-extrabold text-white">No Analyzed Sets Yet</h1>
        <p className="text-sm text-slate-400">
          Record a live multi-phone set or load Golden Set 1 to inspect synchronized 3-plane telemetry and watch cues.
        </p>
        <div className="flex justify-center gap-3">
          <button
            onClick={() => loadGoldenSet(1)}
            className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#B8FF00] text-black font-bold text-sm"
          >
            <Sparkles className="w-4 h-4" />
            <span>Load Golden Set 1</span>
          </button>
          <button
            onClick={() => navigate('/record')}
            className="px-5 py-3 rounded-xl bg-[#181E29] border border-[#242D3D] text-white font-semibold text-sm"
          >
            Go to Record
          </button>
        </div>
      </div>
    );
  }

  const totalDur =
    durationSec || Number(telemetry?.duration_sec || analysis?.safety?.reps?.slice(-1)?.[0]?.end_sec || 12);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Top Set Switcher Bar + Tab Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {setKeys.map((num) => {
            const s = setsMap[String(num)];
            const active = num === activeKey;
            return (
              <button
                key={num}
                onClick={() => setSelectedSetNumber(num)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-mono font-bold border transition-all ${
                  active
                    ? 'bg-[#B8FF00] text-black border-[#B8FF00]'
                    : 'bg-[#11151C] text-slate-300 border-[#242D3D] hover:border-slate-500'
                }`}
              >
                Set {num}
                {s?.is_golden ? ' · golden' : ''}
                {s?.analysis ? ` · ${s.analysis.overall_score}/100` : ' · …'}
              </button>
            );
          })}
        </div>

        {/* View Tabs (Core 3-Cam Videos vs Stretch Proof & 3D) */}
        {!isAnalyzing && !isError && (
          <div className="inline-flex rounded-xl bg-[#11151C] border border-[#242D3D] p-1 text-xs font-semibold">
            <button
              onClick={() => setActiveTab('videos')}
              className={`px-3.5 py-1.5 rounded-lg transition-colors ${
                activeTab === 'videos' ? 'bg-[#B8FF00] text-black font-bold' : 'text-slate-300 hover:text-white'
              }`}
            >
              3 Synced Cameras
            </button>
            <button
              onClick={() => setActiveTab('proof')}
              className={`px-3.5 py-1.5 rounded-lg transition-colors ${
                activeTab === 'proof' ? 'bg-[#B8FF00] text-black font-bold' : 'text-slate-300 hover:text-white'
              }`}
            >
              Proof: 1 vs 3 Phones
            </button>
            <button
              onClick={() => setActiveTab('3d')}
              className={`px-3.5 py-1.5 rounded-lg transition-colors ${
                activeTab === '3d' ? 'bg-[#B8FF00] text-black font-bold' : 'text-slate-300 hover:text-white'
              }`}
            >
              3D Skeleton
            </button>
          </div>
        )}
      </div>

      {/* ERROR RECOVERY STATE */}
      {isError ? (
        <div className="max-w-2xl mx-auto rounded-3xl bg-[#11151C] border border-red-500/50 p-10 text-center space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-red-500/15 border border-red-500/40 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-7 h-7 text-red-400" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-2xl font-extrabold text-white">
              Set {activeKey} Analysis Hit a Snag
            </h2>
            <p className="text-sm text-red-200/90 max-w-lg mx-auto">
              {entry?.error || 'Could not finish analyzing this set. Check your clip uploads and try again.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              onClick={() => analyzeNow(activeKey)}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#B8FF00] hover:bg-[#a6e600] text-black font-extrabold text-sm"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Retry Analysis</span>
            </button>
            <button
              onClick={() => navigate('/record')}
              className="px-5 py-3 rounded-xl bg-[#181E29] hover:bg-[#222B3B] border border-[#242D3D] text-white font-semibold text-sm"
            >
              Back to Record
            </button>
          </div>
        </div>
      ) : isAnalyzing ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 rounded-3xl bg-[#11151C] border border-[#242D3D] p-12 flex flex-col items-center justify-center text-center space-y-5 min-h-[380px]">
            <div className="w-16 h-16 rounded-2xl bg-[#B8FF00]/15 border border-[#B8FF00]/40 flex items-center justify-center">
              <Loader2 className="w-9 h-9 text-[#B8FF00] animate-spin" />
            </div>
            <div>
              <h2 className="text-2xl font-extrabold text-white">
                Reviewing Set {activeKey}
              </h2>
              <p className="text-sm text-slate-400 mt-1 max-w-md">
                Syncing all 3 camera angles, counting your reps, and putting together your coaching notes...
              </p>
            </div>
            {telemetry?.rep_count !== undefined && (
              <div className="px-4 py-2 rounded-full bg-[#B8FF00]/15 border border-[#B8FF00]/40 text-xs font-mono text-[#B8FF00]">
                Counted {telemetry.rep_count} reps · finishing coach feedback...
              </div>
            )}
          </div>

          <div className="lg:col-span-5 rounded-3xl bg-[#11151C] border border-[#242D3D] p-6 space-y-4">
            <h3 className="text-xs font-mono uppercase tracking-wider text-[#B8FF00]">
              Live Pipeline Progress
            </h3>
            <div className="space-y-3">
              {(entry?.progress_steps?.length
                ? entry.progress_steps
                : [{ step: 'Starting CV normalization & MediaPipe workers...', ts: 0 }]
              ).map((st, idx, arr) => {
                const isLatest = idx === arr.length - 1;
                return (
                  <div
                    key={idx}
                    className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs ${
                      isLatest
                        ? 'bg-[#181E29] border-[#B8FF00]/40 text-white'
                        : 'bg-[#090B0E] border-[#1E2634] text-slate-400'
                    }`}
                  >
                    {isLatest ? (
                      <Loader2 className="w-4 h-4 text-[#B8FF00] animate-spin shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-[#B8FF00] shrink-0 mt-0.5" />
                    )}
                    <span>{st.step}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* COMPLETED RESULT DASHBOARD: 12-Column Split */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT 7 COLUMNS: 3 Synced Videos / Proof / 3D + Coach's Form Notes + Voice Spotter */}
          <div className="lg:col-span-7 space-y-5">
            {/* Keep master clock + 3 video refs mounted so 3D Skeleton plays & scrubs live in sync */}
            <div
              className={`rounded-2xl bg-[#11151C] border border-[#242D3D] p-4 space-y-4 ${
                activeTab === 'proof' ? 'h-0 overflow-hidden opacity-0 pointer-events-none p-0 border-0' : ''
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <button
                    onClick={toggleMasterPlay}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#B8FF00] hover:bg-[#a6e600] text-black font-bold text-xs transition-colors"
                  >
                    {isPlaying ? (
                      <>
                        <Pause className="w-3.5 h-3.5 fill-black" />
                        <span>{activeTab === '3d' ? 'Pause 3D' : 'Pause All 3'}</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 fill-black" />
                        <span>{activeTab === '3d' ? 'Play 3D' : 'Play Synced'}</span>
                      </>
                    )}
                  </button>
                  <span className="font-mono text-xs tabular-nums text-slate-300">
                    <strong className="text-white">{currentTimeSec.toFixed(2)}s</strong> /{' '}
                    {totalDur.toFixed(2)}s
                  </span>
                  <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-slate-400">
                    <kbd className="px-1.5 py-0.5 rounded bg-[#181E29] border border-[#242D3D] text-slate-300">
                      Space
                    </kbd>
                    <kbd className="px-1.5 py-0.5 rounded bg-[#181E29] border border-[#242D3D] text-slate-300">
                      ←/→
                    </kbd>
                  </span>
                </div>

                <div className="px-3 py-1 rounded-full bg-[#181E29] border border-[#242D3D] font-mono text-xs text-[#B8FF00] font-bold">
                  {analysis?.rep_count ?? telemetry?.rep_count ?? 0} Reps Counted
                </div>
              </div>

              {/* 3 Synchronized Video Cards (kept mounted off-height in 3D tab to keep master clock alive) */}
              <div
                className={
                  activeTab === 'videos'
                    ? 'grid grid-cols-1 sm:grid-cols-12 gap-3 items-stretch'
                    : 'h-0 overflow-hidden opacity-0 pointer-events-none'
                }
              >
                {(['front', 'side', 'top'] as CameraAngle[]).map((ang) => {
                  const src = entry?.video_urls?.[ang];
                  const isHighlighted = highlightedPlanes.includes(ang);
                  const refProp =
                    ang === 'front'
                      ? frontVidRef
                      : ang === 'side'
                      ? sideVidRef
                      : topVidRef;
                  const syncMeta = telemetry?.sync?.[ang];
                  const isFront = ang === 'front';

                  return (
                    <div
                      key={ang}
                      className={`rounded-xl overflow-hidden border-2 transition-all bg-black flex flex-col ${
                        isFront ? 'sm:col-span-5 sm:row-span-2' : 'sm:col-span-7'
                      } ${
                        isHighlighted
                          ? 'border-[#B8FF00] shadow-[0_0_20px_rgba(184,255,0,0.35)]'
                          : 'border-[#242D3D]'
                      }`}
                    >
                      <div className="px-2.5 py-1.5 bg-[#0D1117] flex items-center justify-between text-xs font-mono shrink-0">
                        <span
                          className={`font-bold uppercase ${
                            isHighlighted ? 'text-[#B8FF00]' : 'text-white'
                          }`}
                        >
                          {ang} {isFront ? '· MASTER' : ''}
                        </span>
                        {syncMeta && !syncMeta.master && (
                          <span className="text-slate-300">
                            Δ{syncMeta.offset_sec >= 0 ? '+' : ''}
                            {Number(syncMeta.offset_sec).toFixed(2)}s
                          </span>
                        )}
                      </div>
                      {src ? (
                        <video
                          ref={refProp}
                          src={src}
                          playsInline
                          muted
                          preload="auto"
                          onLoadedMetadata={(e) => {
                            if (isFront) {
                              setDurationSec(e.currentTarget.duration || 0);
                            }
                          }}
                          onTimeUpdate={(e) => {
                            if (isFront) {
                              const t = e.currentTarget.currentTime;
                              setCurrentTimeSec(t);
                              syncFollowersToTime(t);
                            }
                          }}
                          onPlay={() => {
                            if (isFront) {
                              sideVidRef.current?.play().catch(() => {});
                              topVidRef.current?.play().catch(() => {});
                              setIsPlaying(true);
                            }
                          }}
                          onPause={() => {
                            if (isFront) {
                              sideVidRef.current?.pause();
                              topVidRef.current?.pause();
                              setIsPlaying(false);
                            }
                          }}
                          onSeeked={(e) => {
                            if (isFront) {
                              syncFollowersToTime(e.currentTarget.currentTime);
                            }
                          }}
                          className={`w-full object-contain bg-black ${
                            isFront ? 'aspect-[9/16] sm:flex-1 sm:aspect-auto' : 'aspect-video'
                          }`}
                        />
                      ) : (
                        <div
                          className={`w-full flex items-center justify-center text-xs font-mono text-slate-400 ${
                            isFront ? 'aspect-[9/16] sm:flex-1 sm:aspect-auto' : 'aspect-video'
                          }`}
                        >
                          No {ang} stream
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Live-Synced 3D Fused Skeleton Canvas (shares Play/Pause + Scrubber below!) */}
              {activeTab === '3d' && (
                <Pose3DViewer
                  cvFullUrl={entry?.cv_full_url}
                  currentTimeSec={currentTimeSec}
                />
              )}

              {/* Master Scrub Bar + Clickable Fault Markers */}
              <div className="pt-2 space-y-2">
                <div className="relative h-7 flex items-center">
                  <input
                    type="range"
                    aria-label="Replay timeline"
                    min={0}
                    max={Math.max(0.1, totalDur)}
                    step={0.05}
                    value={Math.min(currentTimeSec, totalDur)}
                    onChange={(e) =>
                      seekAllVideos(parseFloat(e.target.value), highlightedPlanes)
                    }
                    className="w-full accent-[#B8FF00] cursor-pointer"
                  />
                  {/* Fault Pins above scrubber (enlarged hit target for Fitts's Law) */}
                  {analysis?.findings
                    ?.filter((f) => f.severity !== 'green')
                    .map((f) => {
                      const trainerF = formatFindingForTrainer(f);
                      const leftPct = Math.min(
                        98,
                        Math.max(2, (f.timestamp_sec / Math.max(1, totalDur)) * 100)
                      );
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => {
                            setSelectedFindingId(f.id);
                            seekAllVideos(f.timestamp_sec, f.planes_involved);
                          }}
                          style={{ left: `${leftPct}%` }}
                          title={`${trainerF.title} @ ${f.timestamp_sec}s`}
                          aria-label={`Jump to ${trainerF.title} at ${f.timestamp_sec} seconds`}
                          className="group absolute -top-3 -translate-x-1/2 p-2 flex items-center justify-center cursor-pointer"
                        >
                          <span
                            className={`w-3 h-3 rounded-full border border-black shadow transition-transform group-hover:scale-125 ${
                              f.severity === 'red' ? 'bg-red-500' : 'bg-amber-400'
                            }`}
                          />
                        </button>
                      );
                    })}
                </div>
              </div>
            </div>

            {activeTab === 'proof' && (
              analysis?.proof_comparison ? (
                <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-6 space-y-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs font-mono uppercase text-[#B8FF00]">
                        WHY 3 CAMERAS MATTER · 1 PHONE VS 3 PHONES
                      </p>
                      <h3 className="text-xl font-extrabold text-white mt-0.5">
                        What a Single Front Camera Misses
                      </h3>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="rounded-xl bg-[#090B0E] border border-[#242D3D] p-4 space-y-2">
                      <p className="text-xs font-mono text-slate-400">1 PHONE (FRONT ONLY)</p>
                      <p className="text-2xl font-mono font-black text-amber-300">
                        {analysis.proof_comparison.single_phone_score_estimate}/100{' '}
                        <span className="text-xs font-normal text-slate-400">(Overstated)</span>
                      </p>
                      <ul className="text-xs text-slate-300 space-y-1 pt-1">
                        {analysis.proof_comparison.single_phone_caught.length > 0 ? (
                          analysis.proof_comparison.single_phone_caught.map((c, i) => (
                            <li key={i}>• Spotted: {humanizeTrainerText(c)}</li>
                          ))
                        ) : (
                          <li>• Looked completely fine from the front alone!</li>
                        )}
                      </ul>
                    </div>

                    <div className="rounded-xl bg-[#121A14] border border-[#B8FF00]/50 p-4 space-y-2">
                      <p className="text-xs font-mono text-[#B8FF00]">3 PHONES (FRONT + SIDE + TOP)</p>
                      <p className="text-2xl font-mono font-black text-white">
                        {analysis.proof_comparison.three_phone_score}/100{' '}
                        <span className="text-xs font-normal text-[#B8FF00]">(True 3D Score)</span>
                      </p>
                      <ul className="text-xs text-slate-200 space-y-1 pt-1">
                        {analysis.proof_comparison.three_phones_caught.map((c, i) => (
                          <li key={i}>✓ Caught: {humanizeTrainerText(c)}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  {analysis.proof_comparison.missed_by_single_phone.length > 0 && (
                    <div className="space-y-2.5">
                      <p className="text-xs font-mono uppercase text-red-400">
                        Form Issues Hidden From a Front Camera:
                      </p>
                      {analysis.proof_comparison.missed_by_single_phone.map((m, idx) => {
                        const fm = formatMissedFaultForTrainer(m);
                        return (
                          <button
                            key={idx}
                            onClick={() => {
                              setActiveTab('videos');
                              seekAllVideos(m.timestamp_sec, [m.caught_by_plane]);
                            }}
                            className="w-full text-left p-3.5 rounded-xl bg-red-950/25 hover:bg-red-950/40 border border-red-500/40 flex items-start justify-between gap-3 transition-colors"
                          >
                            <div>
                              <p className="text-sm font-bold text-white">
                                {fm.title} ({m.measured_value}) · Caught by{' '}
                                <span className="text-[#B8FF00] uppercase">{fm.cameraLabel}</span>
                              </p>
                              <p className="text-xs text-slate-300 mt-0.5">{fm.whyMissed}</p>
                            </div>
                            <span className="font-mono text-xs text-[#B8FF00] shrink-0">
                              Jump {m.timestamp_sec.toFixed(1)}s →
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-8 text-center space-y-2">
                  <p className="text-sm font-bold text-white">1 vs 3 Camera Proof Unavailable</p>
                  <p className="text-xs text-slate-400">
                    Record with all 3 angles (or load Golden Set 1) to compare what a single phone misses against 3-camera tracking.
                  </p>
                </div>
              )
            )}

            {/* CLICKABLE COACH'S FORM NOTES */}
            <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-mono uppercase tracking-wider text-slate-200">
                  Coach&apos;s Form Notes
                </h3>
                <span className="text-xs font-mono text-slate-400">
                  Tap any note to jump right to that moment
                </span>
              </div>

              <div className="space-y-2.5">
                {(analysis?.findings || []).map((f: FaultFinding) => {
                  const selected = selectedFindingId === f.id;
                  const trainer = formatFindingForTrainer(f);
                  const sevBadge =
                    f.severity === 'red'
                      ? 'bg-red-500/20 text-red-300 border-red-500/50'
                      : f.severity === 'amber'
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';

                  return (
                    <button
                      key={f.id}
                      onClick={() => {
                        setSelectedFindingId(f.id);
                        if (activeTab === 'proof') setActiveTab('videos');
                        seekAllVideos(f.timestamp_sec, f.planes_involved);
                      }}
                      className={`w-full text-left p-3.5 rounded-xl border transition-all ${
                        selected
                          ? 'bg-[#18202C] border-[#B8FF00]'
                          : 'bg-[#090B0E] border-[#242D3D] hover:border-slate-500'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-mono uppercase font-bold border ${sevBadge}`}
                          >
                            {trainer.severityLabel}
                          </span>
                          {f.fault_number && (
                            <span className="font-mono text-xs text-slate-400">
                              #{f.fault_number}
                            </span>
                          )}
                          <span className="font-bold text-sm text-white">{trainer.title}</span>
                        </div>
                        <span className="font-mono text-xs text-[#B8FF00] font-bold shrink-0 tabular-nums">
                          @{f.timestamp_sec.toFixed(1)}s
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 mt-1.5">
                        {f.measured_value && (
                          <span className="font-mono text-xs text-[#B8FF00] font-semibold">
                            {f.measured_value}
                          </span>
                        )}
                        <div className="flex items-center gap-1 font-mono">
                          {f.planes_involved.map((pl) => (
                            <span
                              key={pl}
                              className="px-1.5 py-0.5 rounded bg-[#181E29] text-slate-200 uppercase text-[11px]"
                            >
                              {pl}
                            </span>
                          ))}
                        </div>
                        {f.detection_owner && (
                          <span className="px-2 py-0.5 rounded bg-[#181E29] text-[11px] font-mono uppercase text-slate-300">
                            {f.detection_owner === 'gemini_visual_primary'
                              ? 'Gemini Visual'
                              : f.detection_owner === 'gemini_plus_cv_proxy'
                              ? 'Gemini + CV'
                              : 'CV + Gemini'}
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-slate-200 mt-2 leading-relaxed">
                        {trainer.explanation}
                      </p>
                      {f.severity !== 'green' && (
                        <p className="text-xs text-[#B8FF00] font-semibold mt-1.5">
                          Coach cue: {trainer.fixCue}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* STRETCH: VOICE / TEXT SPOTTER Q&A BAR */}
            <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-4 space-y-3">
              <form onSubmit={handleAskSpotter} className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[#B8FF00] shrink-0 ml-1" />
                <input
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder='Ask Spotter (e.g., "When did my back arch?" or "How was Rep 5 speed?")'
                  className="flex-1 bg-[#090B0E] border border-[#242D3D] focus:border-[#B8FF00] rounded-xl px-3.5 py-2 text-xs text-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={toggleVoiceMic}
                  className={`p-2 rounded-xl border ${
                    listening
                      ? 'bg-red-600 border-red-500 text-white animate-pulse'
                      : 'bg-[#181E29] border-[#242D3D] text-slate-300 hover:text-white'
                  }`}
                  title="Ask with voice"
                >
                  <Mic className="w-4 h-4" />
                </button>
                <button
                  type="submit"
                  disabled={asking}
                  className="px-4 py-2 rounded-xl bg-[#B8FF00] text-black font-bold text-xs"
                >
                  {asking ? '...' : 'Ask & Seek'}
                </button>
              </form>
              {qaAnswer && (
                <div className="p-3 rounded-xl bg-[#090B0E] border border-[#B8FF00]/30 text-xs text-slate-200">
                  {qaAnswer}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT 5 COLUMNS: Set Summary Card + Mock Pixel Watch Face + Clickable Safety Card + Next Set CTA */}
          <div className="lg:col-span-5 space-y-5">
            {/* 1) SET SUMMARY CARD */}
            {analysis && (
              <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <span className="px-2.5 py-0.5 rounded bg-[#181E29] border border-[#242D3D] font-mono text-[10px] uppercase text-slate-300">
                      {analysis.analysis_source.replace('_', ' ')} · {analysis.model_used}
                    </span>
                    <h2 className="text-xl font-extrabold text-white mt-2">
                      {analysis.detected_equipment}
                    </h2>
                    <p className="text-xs font-mono text-slate-400 mt-0.5">
                      Reps Done:{' '}
                      <strong className="text-white">{analysis.rep_count}</strong>
                      {analysis.target_reps ? ` / ${analysis.target_reps} target` : ''}
                    </p>
                  </div>

                  {/* Score / 100 Pill */}
                  <div
                    className={`px-4 py-3 rounded-2xl border text-center shrink-0 ${
                      analysis.overall_score >= 85
                        ? 'bg-[#B8FF00]/15 border-[#B8FF00] text-[#B8FF00]'
                        : analysis.overall_score >= 70
                        ? 'bg-amber-500/15 border-amber-500 text-amber-300'
                        : 'bg-red-500/15 border-red-500 text-red-300'
                    }`}
                  >
                    <div className="text-3xl font-mono font-black tabular-nums leading-none">
                      {analysis.overall_score}
                    </div>
                    <div className="text-[10px] font-mono opacity-80 mt-0.5">SCORE / 100</div>
                  </div>
                </div>

                <p className="text-sm text-slate-200 leading-relaxed">
                  {humanizeTrainerText(analysis.summary_text)}
                </p>

                {analysis.vs_previous_set && (
                  <div className="p-3 rounded-xl bg-[#B8FF00]/10 border border-[#B8FF00]/30 text-xs font-medium text-[#B8FF00]">
                    {analysis.vs_previous_set}
                  </div>
                )}

                {analysis.cv_vetting_notes && (
                  <div className="p-3 rounded-xl bg-[#090B0E] border border-[#242D3D] text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono uppercase text-[10px] text-slate-400">
                        Gemini Visual Audit of CV Skeleton
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase font-bold ${
                          analysis.cv_tracking_confidence === 'high'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : analysis.cv_tracking_confidence === 'medium'
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-red-500/15 text-red-300'
                        }`}
                      >
                        CV Tracking: {analysis.cv_tracking_confidence || 'high'}
                      </span>
                    </div>
                    <p className="text-slate-300 leading-relaxed">{analysis.cv_vetting_notes}</p>
                  </div>
                )}

                {/* Collapsible Exercise Do's & Don'ts Reference */}
                {(analysis.dos.length > 0 || analysis.donts.length > 0) && (
                  <div className="pt-1 border-t border-[#242D3D]">
                    <button
                      onClick={() => setRulesOpen((v) => !v)}
                      className="w-full flex items-center justify-between py-1.5 text-xs font-mono text-slate-300 hover:text-white"
                    >
                      <span>{friendlyLiftName(analysis.detected_lift)} Form Checklist (Do&apos;s &amp; Don&apos;ts)</span>
                      {rulesOpen ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>
                    {rulesOpen && (
                      <div className="grid grid-cols-1 gap-2 pt-2 text-xs">
                        <div className="p-3 rounded-xl bg-emerald-950/20 border border-emerald-500/30 space-y-1.5 text-emerald-200">
                          {analysis.dos.map((d, i) => (
                            <p key={i}>✓ {humanizeTrainerText(d)}</p>
                          ))}
                        </div>
                        <div className="p-3 rounded-xl bg-red-950/20 border border-red-500/30 space-y-1.5 text-red-200">
                          {analysis.donts.map((d, i) => (
                            <p key={i}>✕ {humanizeTrainerText(d)}</p>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 2) MOCK PIXEL WATCH FACE ("Next-set cue") */}
            {analysis?.next_set_watch_cue && (
              <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5 flex items-center gap-5">
                {/* Circular Pixel Watch Bezel */}
                <div className="w-36 h-36 shrink-0 rounded-full bg-gradient-to-b from-slate-800 to-black p-2 shadow-[0_0_25px_rgba(0,0,0,0.8)] border border-slate-700 flex items-center justify-center">
                  <div className="w-full h-full rounded-full bg-black border border-[#242D3D] p-3 flex flex-col items-center justify-center text-center">
                    <span className="text-[10px] font-mono uppercase tracking-widest text-[#B8FF00]">
                      NEXT-SET CUE
                    </span>
                    <p className="text-sm font-black text-white leading-tight mt-1">
                      {analysis.next_set_watch_cue.headline}
                    </p>
                    <p className="text-[11px] text-slate-300 leading-snug mt-1 line-clamp-2">
                      {analysis.next_set_watch_cue.cue_text}
                    </p>
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="inline-flex items-center gap-1.5 font-mono uppercase text-[#B8FF00]">
                    <Watch className="w-3.5 h-3.5" />
                    <span>Pixel Watch Haptic Cue</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-mono uppercase font-bold border ${
                        analysis.next_set_watch_cue.priority === 'critical'
                          ? 'bg-red-500/20 text-red-300 border-red-500/40'
                          : analysis.next_set_watch_cue.priority === 'warning'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-[#B8FF00]/15 text-[#B8FF00] border-[#B8FF00]/40'
                      }`}
                    >
                      {analysis.next_set_watch_cue.priority} priority
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    Delivered to your wrist before the next set so you can focus on one cue without checking the laptop.
                  </p>
                  <p className="text-xs font-mono text-slate-400">
                    {analysis.watch_delivery?.detail || 'Watch alerts off (local preview)'}
                  </p>
                </div>
              </div>
            )}

            {/* 3) CLICKABLE SAFETY CARD (Rep-by-rep slowdown & shake -> seeks all 3 videos) */}
            {analysis?.safety && (
              <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {analysis.safety.failure_risk ? (
                      <ShieldAlert className="w-5 h-5 text-red-400" />
                    ) : (
                      <ShieldCheck className="w-5 h-5 text-[#B8FF00]" />
                    )}
                    <h3 className="text-sm font-extrabold text-white">
                      Fatigue &amp; Safety Check
                    </h3>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold uppercase ${
                      analysis.safety.failure_risk
                        ? 'bg-red-500/20 text-red-300 border border-red-500/50'
                        : 'bg-[#B8FF00]/15 text-[#B8FF00] border border-[#B8FF00]/40'
                    }`}
                  >
                    {analysis.safety.failure_risk ? 'Rack Safe Alert' : 'Steady Control'}
                  </span>
                </div>

                <p className="text-xs text-slate-200 leading-relaxed">
                  {formatSafetySummaryForTrainer(analysis.safety)}
                </p>

                <div className="space-y-2">
                  {analysis.safety.reps.map((r) => {
                    const speedPct = Math.min(100, Math.max(0, r.velocity_loss_pct));
                    const shakePct = Math.min(100, Math.max(0, r.wobble_spike_pct / 2));
                    return (
                      <button
                        key={r.rep_number}
                        onClick={() => {
                          if (activeTab === 'proof') setActiveTab('videos');
                          seekAllVideos(r.start_sec, ['front', 'side', 'top']);
                        }}
                        className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors space-y-2 text-xs ${
                          r.danger_flag
                            ? 'bg-red-950/30 border-red-500/50 hover:bg-red-950/50'
                            : 'bg-[#090B0E] border-[#242D3D] hover:border-slate-500'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-white">
                              Rep {r.rep_number}
                            </span>
                            <span className="font-mono text-slate-400 text-[11px]">
                              @{r.start_sec.toFixed(1)}s
                            </span>
                            {r.danger_flag && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/25 text-red-200 font-mono text-[10px] font-bold">
                                <AlertTriangle className="w-3 h-3" />
                                FATIGUE SPIKE
                              </span>
                            )}
                          </div>
                          <Eye className="w-3.5 h-3.5 text-[#B8FF00] shrink-0" />
                        </div>

                        <div className="grid grid-cols-2 gap-3 font-mono tabular-nums text-[11px]">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="text-slate-400">Slowdown</span>
                              <span
                                className={
                                  r.velocity_loss_pct > 20 ? 'text-amber-300 font-semibold' : 'text-slate-200'
                                }
                              >
                                -{r.velocity_loss_pct.toFixed(0)}%
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-[#181E29] overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  r.velocity_loss_pct > 30
                                    ? 'bg-red-500'
                                    : r.velocity_loss_pct > 20
                                    ? 'bg-amber-400'
                                    : 'bg-[#B8FF00]/70'
                                }`}
                                style={{ width: `${Math.max(4, speedPct)}%` }}
                              />
                            </div>
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="text-slate-400">Shake</span>
                              <span
                                className={
                                  r.wobble_spike_pct > 50 ? 'text-red-300 font-semibold' : 'text-slate-300'
                                }
                              >
                                +{r.wobble_spike_pct.toFixed(0)}%
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-[#181E29] overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  r.wobble_spike_pct > 50
                                    ? 'bg-red-500'
                                    : r.wobble_spike_pct > 20
                                    ? 'bg-amber-400'
                                    : 'bg-slate-500'
                                }`}
                                style={{ width: `${Math.max(4, shakePct)}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 4) ACTION FOOTER: Next Set & Finish Session */}
            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                onClick={advanceNextSet}
                className="flex items-center justify-center gap-2 py-4 px-4 rounded-2xl bg-[#B8FF00] hover:bg-[#a6e600] text-black font-extrabold text-sm shadow-[0_0_25px_rgba(184,255,0,0.25)]"
              >
                <span>Next Set</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                onClick={() => navigate('/summary')}
                className="flex items-center justify-center gap-2 py-4 px-4 rounded-2xl bg-[#181E29] hover:bg-[#222B3B] border border-[#242D3D] text-white font-bold text-sm"
              >
                <Flag className="w-4 h-4 text-[#B8FF00]" />
                <span>Finish Session</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
