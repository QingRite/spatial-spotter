import React, { useEffect, useRef, useState } from 'react';
import { Rotate3d } from 'lucide-react';

interface Skeleton3DFrame {
  t: number;
  joints: Record<string, [number, number, number]>;
}

const BONES_3D: [string, string][] = [
  ['11', '12'],
  ['11', '13'],
  ['13', '15'],
  ['12', '14'],
  ['14', '16'],
  ['11', '23'],
  ['12', '24'],
  ['23', '24'],
  ['23', '25'],
  ['25', '27'],
  ['24', '26'],
  ['26', '28'],
];

export const Pose3DViewer: React.FC<{
  cvFullUrl?: string | null;
  currentTimeSec: number;
}> = ({ cvFullUrl, currentTimeSec }) => {
  const [frames, setFrames] = useState<Skeleton3DFrame[]>([]);
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [yawDeg, setYawDeg] = useState<number>(32);
  const [pitchDeg, setPitchDeg] = useState<number>(14);
  const draggingRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0,
  });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!cvFullUrl) {
      setFrames([]);
      setLoadStatus('empty');
      return;
    }
    let cancelled = false;
    setLoadStatus('loading');
    fetch(cvFullUrl)
      .then((r) => {
        if (!r.ok) throw new Error('Failed to load 3D pose');
        return r.json();
      })
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data?.skeleton_3d) && data.skeleton_3d.length > 0) {
          setFrames(data.skeleton_3d);
          setLoadStatus('ready');
        } else {
          setFrames([]);
          setLoadStatus('empty');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFrames([]);
          setLoadStatus('error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cvFullUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#090B0E';
    ctx.fillRect(0, 0, w, h);

    if (loadStatus !== 'ready' || frames.length === 0) {
      ctx.fillStyle = '#94A3B8';
      ctx.font = '14px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      const msg =
        loadStatus === 'loading'
          ? 'Loading 3D skeleton frames...'
          : loadStatus === 'error'
          ? 'Could not load 3D skeleton data for this set.'
          : '3D skeleton replay unavailable for this set.';
      ctx.fillText(msg, w / 2, h / 2);
      ctx.textAlign = 'start';
      return;
    }

    // Nearest frame to master clock currentTimeSec
    let best = frames[0];
    let bestDiff = Math.abs(best.t - currentTimeSec);
    for (const f of frames) {
      const d = Math.abs(f.t - currentTimeSec);
      if (d < bestDiff) {
        best = f;
        bestDiff = d;
      }
    }

    const yaw = (yawDeg * Math.PI) / 180;
    const pitch = (pitchDeg * Math.PI) / 180;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);

    const project = (pt: [number, number, number]): [number, number] => {
      const [x, y, z] = pt;
      const rx = x * cosY + z * sinY;
      const rz = -x * sinY + z * cosY;
      const ry = y * cosP - rz * sinP;
      const depth = rz * cosP + y * sinP + 1.8;
      const scale = (Math.min(w, h) * 1.45) / Math.max(0.6, depth);
      return [w * 0.5 + rx * scale, h * 0.62 - ry * scale];
    };

    // Draw subtle floor grid
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    for (let g = -0.3; g <= 0.31; g += 0.15) {
      const a = project([g, -0.25, -0.3]);
      const b = project([g, -0.25, 0.3]);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();

      const c = project([-0.3, -0.25, g]);
      const d = project([0.3, -0.25, g]);
      ctx.beginPath();
      ctx.moveTo(c[0], c[1]);
      ctx.lineTo(d[0], d[1]);
      ctx.stroke();
    }

    // Draw bones
    ctx.strokeStyle = '#B8FF00';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    for (const [ja, jb] of BONES_3D) {
      const pa = best.joints[ja];
      const pb = best.joints[jb];
      if (!pa || !pb) continue;
      const [x1, y1] = project(pa);
      const [x2, y2] = project(pb);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Draw head & joints
    for (const [k, pt] of Object.entries(best.joints)) {
      const [px, py] = project(pt);
      ctx.beginPath();
      ctx.fillStyle = k === '15' || k === '16' ? '#FFFFFF' : '#B8FF00';
      ctx.arc(px, py, k === '0' ? 9 : 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [frames, loadStatus, currentTimeSec, yawDeg, pitchDeg]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-300">
        <span className="inline-flex items-center gap-1.5 text-[#B8FF00]">
          <Rotate3d className="w-4 h-4" />
          <span>3D FUSED SKELETON · DRAG TO ORBIT</span>
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setYawDeg(0);
              setPitchDeg(8);
            }}
            className="px-2.5 py-1 rounded-lg bg-[#181E29] hover:bg-[#222B3B] text-slate-200 hover:text-white transition-colors"
          >
            Front
          </button>
          <button
            type="button"
            onClick={() => {
              setYawDeg(90);
              setPitchDeg(8);
            }}
            className="px-2.5 py-1 rounded-lg bg-[#181E29] hover:bg-[#222B3B] text-slate-200 hover:text-white transition-colors"
          >
            Side
          </button>
          <button
            type="button"
            onClick={() => {
              setYawDeg(35);
              setPitchDeg(42);
            }}
            className="px-2.5 py-1 rounded-lg bg-[#181E29] hover:bg-[#222B3B] text-slate-200 hover:text-white transition-colors"
          >
            Overhead 45°
          </button>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        width={760}
        height={390}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = { active: true, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current.active) return;
          const dx = e.clientX - draggingRef.current.x;
          const dy = e.clientY - draggingRef.current.y;
          draggingRef.current = { active: true, x: e.clientX, y: e.clientY };
          setYawDeg((prev) => prev + dx * 0.6);
          setPitchDeg((prev) => Math.max(-25, Math.min(75, prev + dy * 0.4)));
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          draggingRef.current.active = false;
        }}
        onPointerCancel={() => {
          draggingRef.current.active = false;
        }}
        className="w-full h-[360px] rounded-xl cursor-grab active:cursor-grabbing border border-[#1A2230] touch-none select-none bg-[#090B0E]"
      />
    </div>
  );
};
