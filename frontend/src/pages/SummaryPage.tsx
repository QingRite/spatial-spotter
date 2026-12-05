import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Award, CheckCircle2, Eye, Play, RotateCcw, ShieldAlert } from 'lucide-react';
import { useSession } from '../context/SessionContext';
import { formatFindingForTrainer } from '../utils/trainerVoice';

export const SummaryPage: React.FC = () => {
  const { athleteName, session, setSelectedSetNumber, clearRoom } = useSession();
  const navigate = useNavigate();
  const [confirmReset, setConfirmReset] = useState(false);

  const completedSets = Object.values(session?.sets || {})
    .filter((s) => s.status === 'complete' && s.analysis)
    .sort((a, b) => a.set_number - b.set_number);

  const avgScore =
    completedSets.length > 0
      ? Math.round(
          completedSets.reduce((acc, s) => acc + (s.analysis?.overall_score || 0), 0) /
            completedSets.length
        )
      : 0;

  const totalRepsDone = completedSets.reduce(
    (acc, s) => acc + (s.analysis?.rep_count || 0),
    0
  );

  const plannedTotalSets = (session?.plan || []).reduce(
    (acc, r) => acc + (Number(r.sets) || 0),
    0
  );

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-mono uppercase text-[#B8FF00]">
            SESSION RECAP · {athleteName || 'ATHLETE'}
          </p>
          <h1 className="text-2xl sm:text-4xl font-extrabold text-white mt-1">
            Workout Summary
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/record')}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#181E29] border border-[#242D3D] text-xs font-bold text-white"
          >
            <Play className="w-3.5 h-3.5 text-[#B8FF00]" />
            <span>Record Another Set</span>
          </button>

          {confirmReset ? (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-red-950/60 border border-red-500/50">
              <span className="text-xs font-medium text-red-200">Clear all sets?</span>
              <button
                onClick={() => {
                  clearRoom();
                  setConfirmReset(false);
                }}
                className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold"
              >
                Confirm
              </button>
              <button
                onClick={() => setConfirmReset(false)}
                className="px-2 py-1 rounded-lg bg-[#181E29] text-slate-300 text-xs"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#B8FF00] hover:bg-[#a6e600] text-black text-xs font-extrabold transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Start New Session</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5">
          <p className="text-xs font-mono uppercase text-slate-400">Sets Completed</p>
          <p className="text-3xl font-mono font-black text-white mt-1 tabular-nums">
            {completedSets.length}
            {plannedTotalSets > 0 && (
              <span className="text-base text-slate-400 font-normal">
                {' '}
                / {plannedTotalSets} planned
              </span>
            )}
          </p>
        </div>

        <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5">
          <p className="text-xs font-mono uppercase text-slate-400">Average Form Score</p>
          <p className="text-3xl font-mono font-black text-[#B8FF00] mt-1 tabular-nums">
            {completedSets.length > 0 ? `${avgScore} / 100` : '--'}
          </p>
        </div>

        <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-5">
          <p className="text-xs font-mono uppercase text-slate-400">Total Verified Reps</p>
          <p className="text-3xl font-mono font-black text-white mt-1 tabular-nums">
            {totalRepsDone}
          </p>
        </div>
      </div>

      {/* Per-Set Breakdown Table */}
      {completedSets.length === 0 ? (
        <div className="rounded-2xl bg-[#11151C] border border-[#242D3D] p-10 text-center text-sm text-slate-400">
          No completed sets in this room yet. Load Golden 1/2 from the top bar or record a live set!
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-[#11151C] border border-[#242D3D]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#242D3D] bg-[#0D1117] text-[11px] font-mono uppercase text-slate-400">
                <th className="py-3.5 px-4">Set</th>
                <th className="py-3.5 px-4">Exercise</th>
                <th className="py-3.5 px-3">Plan vs Done</th>
                <th className="py-3.5 px-3">Score</th>
                <th className="py-3.5 px-4">Primary Fault / Strength</th>
                <th className="py-3.5 px-4">Watch Cue Sent</th>
                <th className="py-3.5 px-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#242D3D] text-sm">
              {completedSets.map((s) => {
                const a = s.analysis!;
                const mainFault =
                  a.findings.find((f) => f.severity === 'red') ||
                  a.findings.find((f) => f.severity === 'amber') ||
                  a.findings[0];
                const mainFaultCopy = mainFault ? formatFindingForTrainer(mainFault) : null;

                return (
                  <tr key={s.set_number} className="hover:bg-[#161C26]">
                    <td className="py-3.5 px-4 font-mono font-bold text-white">
                      Set {s.set_number}
                      {s.is_golden && (
                        <span className="ml-1.5 text-[10px] text-[#B8FF00]">(golden)</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-200 font-medium">
                      {a.detected_equipment}
                    </td>
                    <td className="py-3.5 px-3 font-mono tabular-nums text-slate-300">
                      {a.rep_count}
                      {a.target_reps ? ` / ${a.target_reps} reps` : ' reps'}
                    </td>
                    <td className="py-3.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full font-mono text-xs font-bold ${
                          a.overall_score >= 85
                            ? 'bg-[#B8FF00]/15 text-[#B8FF00]'
                            : a.overall_score >= 70
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-red-500/15 text-red-300'
                        }`}
                      >
                        <Award className="w-3 h-3" />
                        {a.overall_score}/100
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      {mainFault ? (
                        <div className="flex items-center gap-1.5">
                          {a.safety.failure_risk ? (
                            <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
                          ) : (
                            <CheckCircle2 className="w-4 h-4 text-[#B8FF00] shrink-0" />
                          )}
                          <span className="text-slate-200">
                            {mainFaultCopy?.title}{' '}
                            {mainFault.measured_value ? `(${mainFault.measured_value})` : ''}
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-400">Clean mechanics</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-[#B8FF00]">
                      &ldquo;{a.next_set_watch_cue.headline}&rdquo;
                    </td>
                    <td className="py-3.5 px-3 text-right">
                      <button
                        onClick={() => {
                          setSelectedSetNumber(s.set_number);
                          navigate('/result');
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#181E29] hover:bg-[#222B3B] text-xs font-mono text-slate-200"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#B8FF00]" />
                        <span>Replay</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
