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
  const [yawDeg, setYawDeg] = useState<number>(32);
  const [pitchDeg, setPitchDeg] = useState<number>(14);
  const draggingRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0,
  });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!cvFullUrl) return;
    fetch(cvFullUrl)
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data?.skeleton_3d)) {
          setFrames(data.skeleton_3d);
        }
      })
      .catch(() => {});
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

    if (frames.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '13px JetBrains Mono, monospace';
      ctx.fillText('Loading 3D spatial pose frames...', w / 2 - 120, h / 2);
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
  }, [frames, currentTimeSec, yawDeg, pitchDeg]);

  return (
    <div className="rounded-2xl bg-[#090B0E] border border-[#242D3D] p-4 space-y-3">
      <div className="flex items-center justify-between text-xs font-mono text-slate-400">
        <span className="inline-flex items-center gap-1.5 text-[#B8FF00]">
          <Rotate3d className="w-4 h-4" />
          <span>3D FUSED SKELETON · DRAG TO ORBIT (t={currentTimeSec.toFixed(2)}s)</span>
        </span>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setYawDeg(0);
              setPitchDeg(8);
            }}
            className="px-2 py-0.5 rounded bg-[#181E29] hover:text-white"
          >
            Front
          </button>
          <button
            onClick={() => {
              setYawDeg(90);
              setPitchDeg(8);
            }}
            className="px-2 py-0.5 rounded bg-[#181E29] hover:text-white"
          >
            Side
          </button>
          <button
            onClick={() => {
              setYawDeg(35);
              setPitchDeg(42);
            }}
            className="px-2 py-0.5 rounded bg-[#181E29] hover:text-white"
          >
            High-45
          </button>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        width={760}
        height={390}
        onMouseDown={(e) => {
          draggingRef.current = { active: true, x: e.clientX, y: e.clientY };
        }}
        onMouseMove={(e) => {
          if (!draggingRef.current.active) return;
          const dx = e.clientX - draggingRef.current.x;
          const dy = e.clientY - draggingRef.current.y;
          draggingRef.current = { active: true, x: e.clientX, y: e.clientY };
          setYawDeg((prev) => prev + dx * 0.6);
          setPitchDeg((prev) => Math.max(-25, Math.min(75, prev + dy * 0.4)));
        }}
        onMouseUp={() => {
          draggingRef.current.active = false;
        }}
        onMouseLeave={() => {
          draggingRef.current.active = false;
        }}
        className="w-full h-[340px] rounded-xl cursor-grab active:cursor-grabbing border border-[#1A2230]"
      />
    </div>
  );
};
