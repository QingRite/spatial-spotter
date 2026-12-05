import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Dumbbell, Smartphone } from 'lucide-react';
import { useSession } from '../context/SessionContext';

export const LoginPage: React.FC = () => {
  const { athleteName, setAthleteName, updatePlan, session } = useSession();
  const [draft, setDraft] = useState(athleteName);
  const navigate = useNavigate();

  const handleContinue = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim() || 'Athlete';
    setAthleteName(cleaned);
    await updatePlan(session?.plan || []);
    navigate('/workout');
  };

  return (
    <div className="min-h-[calc(100vh-64px)] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md rounded-2xl bg-[#11151C] border border-[#242D3D] p-7 sm:p-8 shadow-2xl">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#B8FF00]/10 border border-[#B8FF00]/30 text-[#B8FF00] text-xs font-mono mb-5">
          <Smartphone className="w-3.5 h-3.5" />
          <span>ZERO-WEARABLE 3-CAMERA SPOTTER</span>
        </div>

        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          Step into the Smart Rack
        </h1>
        <p className="mt-2 text-sm text-slate-400 leading-relaxed">
          Three phones watch every rep from front, side, and overhead — catching hidden form breakdowns and sending one simple cue to your watch before your next set.
        </p>

        <form onSubmit={handleContinue} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="athlete-name"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5"
            >
              Lifter Name (Saved Locally)
            </label>
            <div className="relative">
              <Dumbbell className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="athlete-name"
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="e.g., Alex"
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#090B0E] border border-[#242D3D] focus:border-[#B8FF00] focus:outline-none text-white placeholder-slate-600 text-sm"
              />
            </div>
          </div>

          <button
            type="submit"
            className="w-full flex items-center justify-center gap-2 py-3.5 px-5 rounded-xl bg-[#B8FF00] hover:bg-[#a6e600] text-black font-bold text-sm transition-transform active:scale-[0.99]"
          >
            <span>Continue to Workout Plan</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => navigate('/workout')}
            className="w-full py-2 text-xs text-slate-400 hover:text-slate-200 transition-colors"
          >
            Skip name setup →
          </button>
        </form>
      </div>
    </div>
  );
};
