import React from 'react';
import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import { useSession } from '../context/SessionContext';

export const ToastLayer: React.FC = () => {
  const { toasts, dismissToast } = useSession();

  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex flex-col gap-2 w-[92vw] max-w-lg pointer-events-none">
      {toasts.map((t) => {
        const styles =
          t.variant === 'error'
            ? 'bg-red-950/95 border-red-500 text-red-100 shadow-[0_8px_30px_rgba(239,68,68,0.35)]'
            : t.variant === 'warning'
            ? 'bg-amber-950/95 border-amber-500 text-amber-100 shadow-[0_8px_30px_rgba(245,158,11,0.25)]'
            : 'bg-[#181E29]/95 border-[#B8FF00]/60 text-slate-100 shadow-[0_8px_30px_rgba(184,255,0,0.18)]';

        const Icon =
          t.variant === 'error'
            ? XCircle
            : t.variant === 'warning'
            ? AlertTriangle
            : Info;

        return (
          <div
            key={t.id}
            role="alert"
            className={`pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-xl border backdrop-blur-md text-sm font-medium ${styles}`}
          >
            <div className="flex items-center gap-2.5">
              <Icon className="w-4 h-4 shrink-0" />
              <span>{t.text}</span>
            </div>
            <button
              onClick={() => dismissToast(t.id)}
              className="p-1 rounded hover:bg-white/10 transition-colors"
              aria-label="Dismiss alert"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
