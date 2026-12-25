import { lazy, Suspense, useEffect, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { subscribeToServerWakeUp } from './lib/api';
import { registerServiceWorker } from './lib/push';
import { RequireAuth } from './components/RequireAuth';
import { ScrollToTop } from './components/ScrollToTop';
import LandingPage from './pages/LandingPage';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const CreatePage = lazy(() => import('./pages/CreatePage'));
const ScanPage = lazy(() => import('./pages/ScanPage'));
const ReplyPage = lazy(() => import('./pages/ReplyPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));

function ServerWakeUpBanner() {
  const [waking, setWaking] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(
    () =>
      subscribeToServerWakeUp((isWaking, nextMessage) => {
        setWaking(isWaking);
        setMessage(nextMessage);
      }),
    [],
  );

  if (!waking) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex justify-center px-4"
    >
      <div className="flex items-center gap-2 rounded-full border border-white/15 bg-pine px-4 py-2 text-xs font-semibold text-cream shadow-lift">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        {message}
      </div>
    </div>
  );
}

function RouteFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-cream">
      <Loader2 className="h-6 w-6 animate-spin text-pine" aria-label="Loading page" />
    </div>
  );
}

export default function App() {
  // Register the PWA service worker once so Web Push works even when closed.
  useEffect(() => {
    void registerServiceWorker();
  }, []);

  return (
    <>
      <ScrollToTop />
      <ServerWakeUpBanner />
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/create"
            element={
              <RequireAuth>
                <CreatePage />
              </RequireAuth>
            }
          />
          <Route
            path="/dashboard"
            element={
              <RequireAuth>
                <DashboardPage />
              </RequireAuth>
            }
          />
          <Route path="/v/:token" element={<ScanPage />} />
          <Route path="/scan/:qrId" element={<ScanPage />} />
          <Route path="/reply" element={<ReplyPage />} />
          <Route path="/reply/:replyToken" element={<ReplyPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </>
  );
}
