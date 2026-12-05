import React from 'react';
import { useNavigate } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Circle,
  ExternalLink,
  Smartphone,
  Sparkles,
  Wifi,
} from 'lucide-react';
import { useSession } from '../context/SessionContext';
import { CameraAngle, LiftType } from '../types';

const DEFAULT_HINTS: Record<CameraAngle, string> = {
  front: 'Chest height · 2.0 m directly in front (Master Clock · L/R symmetry & forearm stack)',
  side: 'Shoulder height · 2.0 m at 90° side profile (Trunk lean, lumbar arch & bar path)',
  top: 'High 45° overhead angle · 1.8 m tilted down (Scapular-plane elbow path & rotational tilt)',
};

const ROLE_SUBTITLES: Record<CameraAngle, string> = {
  front: 'MASTER CLOCK · CORONAL PLANE',
  side: 'SAGITTAL PLANE · SPINE & BAR PATH',
  top: 'TRANSVERSE / HIGH-45° · SCAPULAR PLANE',
};

export const PairPage: React.FC = () => {
  const { roomCode, config, session, loadGoldenSet, pushToast } = useSession();
  const navigate = useNavigate();

  const effectiveLift: LiftType =
    session?.effective_lift && session.effective_lift !== 'auto'
      ? session.effective_lift
      : 'ohp';

  const profileMeta = config?.profiles?.[effectiveLift];
  const hints = profileMeta?.placement_hints || DEFAULT_HINTS;
  const allReady = session?.all_phones_ready ?? false;

  const readyCount = (['front', 'side', 'top'] as CameraAngle[]).filter(
    (a) => session?.phones?.[a]?.ready
  ).length;

  const copyLink = (url: string, angle: string) => {
    navigator.clipboard
      .writeText(url)
      .then(() => pushToast(`Copied ${angle.toUpperCase()} camera URL.`, 'info'))
      .catch(() => {});
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-mono text-slate-400">
            STEP 2 OF 4 · MULTI-PHONE SPATIAL PAIRING · ROOM{' '}
            <span className="text-[#B8FF00] font-bold">{roomCode}</span>
          </p>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white mt-1">
            Scan QR codes on 3 phones ·{' '}
            <span className="text-[#B8FF00]">
              {profileMeta?.display_name || 'Shoulder Press (Seated OHP)'}
            </span>
          </h1>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={() => navigate('/workout')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#11151C] border border-[#242D3D] text-xs font-semibold text-slate-300 hover:text-white"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Edit Plan</span>
          </button>

          <button
            onClick={() => loadGoldenSet(1)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#181E29] border border-[#B8FF00]/30 text-xs font-semibold text-[#B8FF00]"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Skip to Golden 1</span>
          </button>
        </div>
      </div>

      {/* 3 Camera QR Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {(['front', 'side', 'top'] as CameraAngle[]).map((angle) => {
          const camUrl = `${window.location.origin}/cam?room=${encodeURIComponent(
            roomCode
          )}&angle=${angle}`;
          const p = session?.phones?.[angle];
          const isReady = p?.ready ?? false;

          return (
            <div
              key={angle}
              className={`rounded-2xl p-6 border transition-all flex flex-col justify-between ${
                isReady
                  ? 'bg-[#121A14] border-[#B8FF00] shadow-[0_0_25px_rgba(184,255,0,0.12)]'
                  : 'bg-[#11151C] border-[#242D3D]'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`px-3 py-1 rounded-lg text-xs font-mono font-extrabold uppercase ${
                      isReady
                        ? 'bg-[#B8FF00] text-black'
                        : 'bg-[#181E29] text-white border border-[#242D3D]'
                    }`}
                  >
                    {angle} CAM
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {ROLE_SUBTITLES[angle]}
                  </span>
                </div>

                {/* QR Code Container */}
                <div className="my-5 flex justify-center">
                  <div className="p-3.5 rounded-2xl bg-white shadow-inner">
                    <QRCodeSVG value={camUrl} size={168} level="M" />
                  </div>
                </div>

                {/* Placement Hint */}
                <p className="text-xs text-slate-300 leading-relaxed bg-[#090B0E]/80 border border-[#242D3D] rounded-xl p-3">
                  {hints[angle]}
                </p>

                {/* Live 3-Point Readiness Checklist */}
                <div className="mt-4 space-y-2 text-xs font-medium">
                  <CheckRow label="WebSocket Connected" ok={Boolean(p?.connected)} icon={Wifi} />
                  <CheckRow label="Rear Camera Active" ok={Boolean(p?.camera_on)} icon={Camera} />
                  <CheckRow
                    label="Landscape Orientation"
                    ok={Boolean(p?.landscape)}
                    icon={Smartphone}
                  />
                </div>
              </div>

              {/* Quick Dev / Copy Helpers */}
              <div className="mt-5 pt-3 border-t border-[#242D3D] flex items-center justify-between text-[11px] font-mono">
                <button
                  onClick={() => copyLink(camUrl, angle)}
                  className="text-slate-400 hover:text-white underline"
                >
                  Copy link
                </button>
                <a
                  href={camUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#B8FF00] hover:underline"
                >
                  <span>Open /cam tab</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          );
        })}
      </div>

      {/* Unlock Start Bar */}
      <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-bold text-white">
            Readiness: {readyCount} / 3 phones locked in landscape
          </p>
          <p className="text-xs text-slate-400">
            {allReady
              ? 'All 3 cameras connected, streaming, and oriented in landscape. Ready to spot!'
              : 'Scan each QR code, tap "Enable Camera", and rotate all 3 phones sideways into landscape.'}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {!allReady && (
            <button
              onClick={() => navigate('/record')}
              className="px-3.5 py-2.5 rounded-xl text-xs font-mono text-slate-400 hover:text-slate-200 border border-[#242D3D] hover:border-slate-500 transition-colors"
              title="Proceed to /record with partial cameras for solo bench testing"
            >
              Solo / dev bypass →
            </button>
          )}

          <button
            disabled={!allReady}
            onClick={() => navigate('/record')}
            className={`inline-flex items-center gap-2 px-7 py-3.5 rounded-xl font-extrabold text-sm transition-all ${
              allReady
                ? 'bg-[#B8FF00] hover:bg-[#a6e600] text-black shadow-[0_0_24px_rgba(184,255,0,0.35)] cursor-pointer'
                : 'bg-[#181E29] text-slate-500 border border-[#242D3D] cursor-not-allowed'
            }`}
          >
            <span>Start Recording Session</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

function CheckRow({
  label,
  ok,
  icon: Icon,
}: {
  label: string;
  ok: boolean;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div
      className={`flex items-center justify-between px-3 py-1.5 rounded-lg border ${
        ok
          ? 'bg-[#B8FF00]/10 border-[#B8FF00]/30 text-[#B8FF00]'
          : 'bg-[#0D1117] border-[#1E2634] text-slate-500'
      }`}
    >
      <span className="inline-flex items-center gap-2">
        <Icon className="w-3.5 h-3.5" />
        <span>{label}</span>
      </span>
      {ok ? <CheckCircle2 className="w-4 h-4" /> : <Circle className="w-4 h-4 opacity-40" />}
    </div>
  );
}
