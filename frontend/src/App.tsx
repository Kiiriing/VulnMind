import { Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, ToastProvider, useAuth } from "./lib/context";
import { AppLayout } from "./components/AppLayout";
import LoginPage from "./pages/LoginPage";
import AgentPage from "./pages/AgentPage";
import WorkspacePage from "./pages/WorkspacePage";
import ScansPage from "./pages/ScansPage";
import ScanDetailPage from "./pages/ScanDetailPage";
import SourcesPage from "./pages/SourcesPage";
import PatchesPage from "./pages/PatchesPage";
import VerificationPage from "./pages/VerificationPage";
import SettingsPage from "./pages/SettingsPage";
import TokenPage from "./pages/TokenPage";

function RequireAuth() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="login-wrap">
        <div className="row">
          <span className="spinner" />
          <span className="muted">正在载入工作台…</span>
        </div>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return (
    <AppLayout>
      <Outlet />
    </AppLayout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<RequireAuth />}>
            <Route path="/" element={<Navigate to="/agent" replace />} />
            <Route path="/agent" element={<AgentPage />} />
            <Route path="/workspace" element={<WorkspacePage />} />
            <Route path="/scans" element={<ScansPage />} />
            <Route path="/scans/:scanId" element={<ScanDetailPage />} />
            <Route path="/sources" element={<SourcesPage />} />
            <Route path="/patches" element={<PatchesPage />} />
            <Route path="/verification" element={<VerificationPage />} />
            <Route path="/usage" element={<TokenPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/agent" replace />} />
        </Routes>
      </ToastProvider>
    </AuthProvider>
  );
}
