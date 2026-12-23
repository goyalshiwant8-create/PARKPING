import { Route, Routes } from 'react-router-dom';
import { RequireAuth } from './components/RequireAuth';
import { ScrollToTop } from './components/ScrollToTop';
import LandingPage from './pages/LandingPage';
import DashboardPage from './pages/DashboardPage';
import CreatePage from './pages/CreatePage';
import LoginPage from './pages/LoginPage';
import ScanPage from './pages/ScanPage';
import ReplyPage from './pages/ReplyPage';
import NotFoundPage from './pages/NotFoundPage';

export default function App() {
  return (
    <>
      <ScrollToTop />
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
    </>
  );
}
