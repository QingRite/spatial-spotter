import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ClipboardPaste,
  Plus,
  QrCode,
  Sparkles,
  Trash2,
  Play,
  User,
} from 'lucide-react';
import { useSession } from '../context/SessionContext';
import { LiftOverride, WorkoutPlanRow } from '../types';

export function inferLiftClient(exerciseName: string): LiftOverride {
  const n = (exerciseName || '').toLowerCase();
  if (!n.trim()) return 'auto';
  if (
    n.includes('shoulder') ||
    n.includes('ohp') ||
    n.includes('overhead') ||
    n.includes('military') ||
    n.includes('arnold') ||
    n.includes('db press')
  ) {
    return 'ohp';
  }
  if (n.includes('bench') || n.includes('chest press') || n.includes('incline')) {
    return 'bench';
  }
  if (n.includes('squat') || n.includes('goblet')) {
    return 'squat';
  }
  if (n.includes('press')) return 'ohp';
  return 'auto';
}

function parseSheetsTsv(rawText: string): WorkoutPlanRow[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const rows: WorkoutPlanRow[] = [];
  lines.forEach((line, idx) => {
    const cols = line.includes('\t')
      ? line.split('\t').map((c) => c.trim())
      : line.split(',').map((c) => c.trim());

    // Skip header row if pasted from Google Sheets
    if (
      idx === 0 &&
      cols[0] &&
      /^(exercise|movement|lift)$/i.test(cols[0])
    ) {
      return;
    }

    const exercise = cols[0] || `Exercise ${rows.length + 1}`;
    const sets = Math.max(1, parseInt(cols[1] || '3', 10) || 3);
    const reps = cols[2] || '8';
    const weight = cols[3] || '2x8 kg';
    const restRaw = cols[4] ? parseInt(cols[4].replace(/[^\d]/g, ''), 10) : 90;
    const rest_sec = Math.max(15, restRaw || 90);

    rows.push({
      id: `row_${Date.now()}_${idx}`,
      exercise,
      sets,
      reps,
      weight,
      rest_sec,
      inferred_lift: inferLiftClient(exercise),
    });
  });

  return rows;
}

const SAMPLE_OHP_PLAN: WorkoutPlanRow[] = [
  {
    id: 'sample_1',
    exercise: 'Seated Dumbbell Shoulder Press',
    sets: 3,
    reps: '8',
    weight: '2×8 kg',
    rest_sec: 90,
    inferred_lift: 'ohp',
  },
  {
    id: 'sample_2',
    exercise: 'Barbell Bench Press',
    sets: 3,
    reps: '6',
    weight: '50 kg',
    rest_sec: 120,
    inferred_lift: 'bench',
  },
];

export const WorkoutPage: React.FC = () => {
  const { athleteName, session, updatePlan, loadGoldenSet, pushToast } = useSession();
  const navigate = useNavigate();

  const [rows, setRows] = useState<WorkoutPlanRow[]>(session?.plan || []);
  const [undoRows, setUndoRows] = useState<WorkoutPlanRow[] | null>(null);
  const [pasteBoxOpen, setPasteBoxOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');

  // Keep rows synchronized when room changes or initial session state loads
  useEffect(() => {
    if (session?.plan) {
      setRows(session.plan);
      setUndoRows(null);
    }
  }, [session?.room]);

  useEffect(() => {
    if (session?.plan && session.plan.length > 0 && rows.length === 0) {
      setRows(session.plan);
    }
  }, [session?.plan]);

  const syncRows = async (nextRows: WorkoutPlanRow[]) => {
    setRows(nextRows);
    await updatePlan(nextRows);
  };

  // Global Ctrl+V / Cmd+V listener when not focused inside an input cell
  useEffect(() => {
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const txt = e.clipboardData?.getData('text/plain') || '';
      if (txt.includes('\t') || txt.includes('\n')) {
        const parsed = parseSheetsTsv(txt);
        if (parsed.length > 0) {
          e.preventDefault();
          syncRows(parsed);
          pushToast(`Imported ${parsed.length} workout row(s) from clipboard.`, 'info');
        }
      }
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [pushToast]);

  const handleFieldChange = (
    idx: number,
    field: keyof WorkoutPlanRow,
    val: string | number
  ) => {
    const updated = rows.map((r, i) => {
      if (i !== idx) return r;
      const next = { ...r, [field]: val };
      if (field === 'exercise') {
        next.inferred_lift = inferLiftClient(String(val));
      }
      return next;
    });
    setRows(updated);
  };

  const commitEdits = () => {
    updatePlan(rows);
  };

  const addBlankRow = () => {
    const next: WorkoutPlanRow[] = [
      ...rows,
      {
        id: `row_${Date.now()}`,
        exercise: 'Seated Dumbbell Shoulder Press',
        sets: 3,
        reps: '8',
        weight: '2×8 kg',
        rest_sec: 90,
        inferred_lift: 'ohp',
      },
    ];
    syncRows(next);
  };

  const deleteRow = (idx: number) => {
    setUndoRows(rows);
    const next = rows.filter((_, i) => i !== idx);
    syncRows(next);
  };

  const handleUndo = () => {
    if (!undoRows) return;
    syncRows(undoRows);
    setUndoRows(null);
  };

  const handleImportPasteBox = () => {
    const parsed = parseSheetsTsv(pasteText);
    if (parsed.length === 0) {
      pushToast('Paste tab-separated Google Sheets rows (Exercise · Sets · Reps · Weight · Rest).', 'warning');
      return;
    }
    syncRows(parsed);
    setPasteText('');
    setPasteBoxOpen(false);
    pushToast(`Imported ${parsed.length} exercise(s).`, 'info');
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
            <span>WORKOUT PLAN</span>
            {athleteName && (
              <button
                onClick={() => navigate('/login')}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#181E29] text-slate-300 hover:text-[#B8FF00]"
              >
                <User className="w-3 h-3" />
                <span>{athleteName}</span>
              </button>
            )}
          </div>
          <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white mt-1">
            Three phones. <span className="text-[#B8FF00]">One spotter.</span>
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => setPasteBoxOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#11151C] hover:bg-[#181E29] border border-[#242D3D] text-xs font-semibold text-slate-200 transition-colors"
          >
            <ClipboardPaste className="w-4 h-4 text-[#B8FF00]" />
            <span>Paste Google Sheets (TSV)</span>
          </button>

          <button
            onClick={addBlankRow}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#11151C] hover:bg-[#181E29] border border-[#242D3D] text-xs font-semibold text-slate-200 transition-colors"
          >
            <Plus className="w-4 h-4 text-[#B8FF00]" />
            <span>Add Exercise</span>
          </button>
        </div>
      </div>

      {/* Paste TSV Drawer */}
      {pasteBoxOpen && (
        <div className="rounded-2xl bg-[#11151C] border border-[#B8FF00]/40 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono text-[#B8FF00]">
              PASTE FROM GOOGLE SHEETS (Columns: Exercise · Sets · Reps · Weight · Rest sec)
            </p>
            <button
              onClick={() =>
                setPasteText(
                  'Seated Dumbbell Shoulder Press\t3\t8\t2x8 kg\t90\nBarbell Bench Press\t3\t6\t50 kg\t120\nBack Squat\t3\t5\t70 kg\t150'
                )
              }
              className="text-xs underline text-slate-400 hover:text-white"
            >
              Fill sample TSV
            </button>
          </div>
          <textarea
            rows={4}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={'Seated Dumbbell Shoulder Press\t3\t8\t2x8 kg\t90'}
            className="w-full rounded-xl bg-[#090B0E] border border-[#242D3D] p-3 text-xs font-mono text-slate-200 focus:border-[#B8FF00] focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setPasteBoxOpen(false)}
              className="px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:text-white"
            >
              Cancel
            </button>
            <button
              onClick={handleImportPasteBox}
              className="px-4 py-1.5 rounded-lg bg-[#B8FF00] text-black text-xs font-bold"
            >
              Import Plan
            </button>
          </div>
        </div>
      )}

      {/* Undo Banner for Accidental Row Delete */}
      {undoRows && (
        <div className="rounded-xl bg-[#181E29] border border-[#B8FF00]/40 px-4 py-2.5 flex items-center justify-between text-xs">
          <span className="text-slate-200">Exercise removed from plan.</span>
          <div className="flex items-center gap-3">
            <button
              onClick={handleUndo}
              className="font-bold text-[#B8FF00] hover:underline"
            >
              Undo
            </button>
            <button
              onClick={() => setUndoRows(null)}
              className="text-slate-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Empty State OR Editable Workout Table */}
      {rows.length === 0 ? (
        <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-8 sm:p-12 text-center space-y-6">
          <div className="max-w-xl mx-auto space-y-2">
            <p className="text-lg font-semibold text-white">
              Ready to watch your form from every angle
            </p>
            <p className="text-sm text-slate-400">
              Press <kbd className="px-1.5 py-0.5 rounded bg-[#181E29] border border-[#242D3D] font-mono text-xs text-slate-200">Ctrl+V</kbd> anywhere on this page to paste rows straight from Google Sheets, load our Shoulder Press template, or jump right into pairing or Golden Set 1.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={() => syncRows(SAMPLE_OHP_PLAN)}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#B8FF00] hover:bg-[#a6e600] text-black font-bold text-sm transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Load Shoulder Press Plan</span>
            </button>

            <button
              onClick={() => navigate('/pair')}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#181E29] hover:bg-[#222B3B] text-white border border-[#242D3D] font-semibold text-sm transition-colors"
            >
              <QrCode className="w-4 h-4 text-[#B8FF00]" />
              <span>Pair 3 Phones</span>
            </button>

            <button
              onClick={() => loadGoldenSet(1)}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#181E29] hover:bg-[#222B3B] text-[#B8FF00] border border-[#B8FF00]/40 font-semibold text-sm transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              <span>Run Golden Set 1 Demo</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="overflow-x-auto rounded-2xl bg-[#11151C] border border-[#242D3D]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#242D3D] text-[11px] font-mono uppercase text-slate-400 bg-[#0D1117]">
                  <th className="py-3.5 px-4">Exercise</th>
                  <th className="py-3.5 px-3 w-20">Sets</th>
                  <th className="py-3.5 px-3 w-24">Reps</th>
                  <th className="py-3.5 px-3 w-32">Weight</th>
                  <th className="py-3.5 px-3 w-28">Rest (s)</th>
                  <th className="py-3.5 px-3 w-36">Lift Mode</th>
                  <th className="py-3.5 px-3 w-12"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#242D3D] text-sm">
                {rows.map((row, idx) => (
                  <tr key={row.id} className="hover:bg-[#161C26] transition-colors">
                    <td className="p-2.5 px-4">
                      <input
                        value={row.exercise}
                        onChange={(e) => handleFieldChange(idx, 'exercise', e.target.value)}
                        onBlur={commitEdits}
                        className="w-full bg-[#090B0E] border border-[#242D3D] hover:border-slate-500 focus:border-[#B8FF00] rounded px-2.5 py-1 text-white font-medium focus:outline-none transition-colors"
                      />
                    </td>
                    <td className="p-2.5 px-3">
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={row.sets}
                        onChange={(e) =>
                          handleFieldChange(idx, 'sets', Math.max(1, Number(e.target.value)))
                        }
                        onBlur={commitEdits}
                        className="w-16 bg-[#090B0E] border border-[#242D3D] focus:border-[#B8FF00] rounded px-2 py-1 text-center font-mono tabular-nums text-white focus:outline-none"
                      />
                    </td>
                    <td className="p-2.5 px-3">
                      <input
                        value={row.reps}
                        onChange={(e) => handleFieldChange(idx, 'reps', e.target.value)}
                        onBlur={commitEdits}
                        className="w-20 bg-[#090B0E] border border-[#242D3D] focus:border-[#B8FF00] rounded px-2 py-1 text-center font-mono tabular-nums text-white focus:outline-none"
                      />
                    </td>
                    <td className="p-2.5 px-3">
                      <input
                        value={row.weight}
                        onChange={(e) => handleFieldChange(idx, 'weight', e.target.value)}
                        onBlur={commitEdits}
                        className="w-28 bg-[#090B0E] border border-[#242D3D] focus:border-[#B8FF00] rounded px-2 py-1 font-mono text-white focus:outline-none"
                      />
                    </td>
                    <td className="p-2.5 px-3">
                      <input
                        type="number"
                        min={15}
                        step={15}
                        value={row.rest_sec}
                        onChange={(e) =>
                          handleFieldChange(idx, 'rest_sec', Math.max(15, Number(e.target.value)))
                        }
                        onBlur={commitEdits}
                        className="w-20 bg-[#090B0E] border border-[#242D3D] focus:border-[#B8FF00] rounded px-2 py-1 text-center font-mono tabular-nums text-white focus:outline-none"
                      />
                    </td>
                    <td className="p-2.5 px-3">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-mono uppercase border ${
                          row.inferred_lift === 'ohp'
                            ? 'bg-[#B8FF00]/15 text-[#B8FF00] border-[#B8FF00]/40'
                            : 'bg-[#181E29] text-slate-300 border-[#242D3D]'
                        }`}
                      >
                        {row.inferred_lift === 'ohp'
                          ? 'OHP (#1)'
                          : row.inferred_lift.toUpperCase()}
                      </span>
                    </td>
                    <td className="p-2.5 px-3 text-right">
                      <button
                        onClick={() => deleteRow(idx)}
                        className="p-1.5 rounded hover:bg-red-950/60 text-slate-500 hover:text-red-400 transition-colors"
                        title="Remove row"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Footer CTA */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
            <p className="text-xs text-slate-400">
              Tip: Copy cells in Google Sheets and press <span className="font-mono text-slate-200">Ctrl+V</span> anytime to replace this table.
            </p>
            <div className="flex items-center gap-3">
              {session?.all_phones_ready && (
                <button
                  onClick={() => navigate('/record')}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#181E29] hover:bg-[#222B3B] border border-[#B8FF00]/40 text-[#B8FF00] font-bold text-sm"
                >
                  <Play className="w-4 h-4" />
                  <span>Jump to Record</span>
                </button>
              )}
              <button
                onClick={() => {
                  commitEdits();
                  navigate('/pair');
                }}
                className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-[#B8FF00] hover:bg-[#a6e600] text-black font-extrabold text-sm shadow-[0_0_20px_rgba(184,255,0,0.25)] transition-all"
              >
                <QrCode className="w-4 h-4" />
                <span>Pair 3 Phones →</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
