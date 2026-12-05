import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider } from './context/SessionContext';
import { TopBar } from './components/TopBar';
import { ToastLayer } from './components/ToastLayer';
import { LoginPage } from './pages/LoginPage';
import { WorkoutPage } from './pages/WorkoutPage';
import { PairPage } from './pages/PairPage';
import { RecordPage } from './pages/RecordPage';
import { ResultPage } from './pages/ResultPage';
import { SummaryPage } from './pages/SummaryPage';
import { CamPage } from './pages/CamPage';

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <SessionProvider>
        <div className="min-h-screen flex flex-col bg-[#090B0E] text-slate-100">
          <TopBar />
          <main className="flex-1">
            <Routes>
              <Route path="/" element={<Navigate to="/workout" replace />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/workout" element={<WorkoutPage />} />
              <Route path="/pair" element={<PairPage />} />
              <Route path="/record" element={<RecordPage />} />
              <Route path="/result" element={<ResultPage />} />
              <Route path="/summary" element={<SummaryPage />} />
              <Route path="/cam" element={<CamPage />} />
              <Route path="*" element={<Navigate to="/workout" replace />} />
            </Routes>
          </main>
          <ToastLayer />
        </div>
      </SessionProvider>
    </BrowserRouter>
  );
};

export default App;
