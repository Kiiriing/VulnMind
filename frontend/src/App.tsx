import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AuthProvider, ToastProvider, useAuth } from "./lib/context";
import { AccountProvider, useAccount } from "./lib/account";
import { PetProvider } from "./lib/petRuntime";
import { AppLayout } from "./components/AppLayout";
import { AgentLogin } from "./components/AgentLogin";
import { BootLoader, WelcomeScreen } from "./components/welcome/WelcomeScreen";
import { landingTarget, markReachedAgent, pageForPath, pathForPage, readResume, rememberPage } from "./lib/resume";
import AgentPage from "./pages/AgentPage";

const WorkspacePage = lazy(() => import("./pages/WorkspacePage"));
const ScansPage = lazy(() => import("./pages/ScansPage"));
const ScanDetailPage = lazy(() => import("./pages/ScanDetailPage"));
const SourcesPage = lazy(() => import("./pages/SourcesPage"));
const PatchesPage = lazy(() => import("./pages/PatchesPage"));
const VerificationPage = lazy(() => import("./pages/VerificationPage"));
const ProfilePage = lazy(() => import("./pages/ProfilePage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));

const WELCOME_DONE_KEY = "vh.welcomeDone.v1";

function readWelcomeDone() {
  try {
    return window.sessionStorage.getItem(WELCOME_DONE_KEY) === "1";
  } catch {
    return false;
  }
}

function markWelcomeDone() {
  try {
    window.sessionStorage.setItem(WELCOME_DONE_KEY, "1");
  } catch {
    // 存储不可用时本次会话仍由 EntryGate 状态保证不重复播放。
  }
}

/** 等待身份就绪后进入入口闸门；未登录也照常展示欢迎页与 Agent 访客视图。 */
function AuthGate() {
  const { loading, user } = useAuth();
  const { loading: accountLoading } = useAccount();
  if (loading) return <BootLoader />;
  // 等待账户偏好就绪后再决定是否恢复上次页面，避免误跳转。
  if (user && accountLoading) return <BootLoader />;
  return <EntryGate />;
}

/** 业务页面需要登录：未登录时跳转登录页并带上回跳地址。 */
function RequireUser() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: location.pathname + location.search + location.hash }}
      />
    );
  }
  return <Outlet />;
}

/** 登录页：已登录访问时直接回到目标页；未登录时展示登录界面。 */
function LoginRoute() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <BootLoader />;
  const rawFrom = (location.state as { from?: string } | null)?.from ?? null;
  if (user) return <Navigate to={landingTarget(user.id, rawFrom)} replace />;
  return <AgentLogin />;
}

/**
 * 入口闸门：
 * 首次访问干净入口先展示欢迎页，点击后原地转场到 Agent（无需登录）；
 * 已登录回访时直接恢复上次业务页；未登录时由 Agent 页面和各路由自行引导登录。
 */
function EntryGate() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { prefs } = useAccount();

  const [boot] = useState(() => {
    const clean =
      (location.pathname === "/" || location.pathname === "/agent") &&
      !location.search &&
      !location.hash;
    const sessionDone = readWelcomeDone();
    const record = user ? readResume(user.id) : null;
    const reached = Boolean(record?.reachedAgent) || sessionDone;
    const last = record?.last.page ?? "agent";
    const restore = prefs.restore_last_page;
    return {
      key: location.key,
      sessionDone,
      showWelcome: clean && !reached,
      redirectTo:
        user && restore && clean && record?.reachedAgent && last !== "agent"
          ? pathForPage(last)
          : null,
    };
  });

  const [leftEntry, setLeftEntry] = useState(false);
  const [phase, setPhase] = useState<"welcome" | "transition" | "app">(
    boot.showWelcome ? "welcome" : "app",
  );
  const [agentMounted, setAgentMounted] = useState(!boot.showWelcome);
  const [released, setReleased] = useState(false);
  const [redirecting, setRedirecting] = useState(Boolean(boot.redirectTo));
  const mountTimer = useRef<number | null>(null);
  const finalized = useRef(false);

  // 登录成功后（欢迎页之后或深链进入）：为该账号补记首次进入标记与当前业务页。
  useEffect(() => {
    if (!user) return;
    if (readResume(user.id)?.reachedAgent) return;
    if (!boot.sessionDone && boot.showWelcome && phase !== "app") return;
    markReachedAgent(user.id);
    const page = pageForPath(location.pathname);
    if (page && page !== "agent") rememberPage(user.id, page);
    // 仅在登录态变化时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    if (location.key !== boot.key) setLeftEntry(true);
  }, [location.key, boot.key]);

  // 已登录冷启动回访：用一次站内 replace 恢复到上次业务页。
  useEffect(() => {
    if (!redirecting || !boot.redirectTo) return;
    navigate(boot.redirectTo, { replace: true });
    setRedirecting(false);
    // 只执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redirecting]);

  useEffect(
    () => () => {
      if (mountTimer.current) window.clearTimeout(mountTimer.current);
      mountTimer.current = null;
    },
    [],
  );

  const handleEnterStart = useCallback(() => {
    setPhase("transition");
    // 点击即视为完成首次欢迎，转场期间切换路由或卸载组件也不会重播。
    markWelcomeDone();
    if (user) markReachedAgent(user.id);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setAgentMounted(true);
      return;
    }
    // 约 110ms 时在下层挂载真实 Agent 页面，欢迎层继续播放遮幕转场。
    if (mountTimer.current) window.clearTimeout(mountTimer.current);
    mountTimer.current = window.setTimeout(() => {
      mountTimer.current = null;
      setAgentMounted(true);
    }, 110);
  }, [user]);

  const handleEntered = useCallback(() => {
    if (finalized.current) return;
    finalized.current = true;
    if (mountTimer.current) {
      window.clearTimeout(mountTimer.current);
      mountTimer.current = null;
    }
    setAgentMounted(true);
    setPhase("app");
    setReleased(true);
    markWelcomeDone();
    if (user) markReachedAgent(user.id);
  }, [user]);

  if (redirecting) {
    return <BootLoader />;
  }

  const welcomeVisible =
    boot.showWelcome && !leftEntry && location.key === boot.key && phase !== "app";
  const appVisible = !welcomeVisible || agentMounted;
  const fromWelcome = released && !leftEntry && location.key === boot.key && phase === "app";
  // 欢迎页开始收拢时下层工作台就已挂载，入场动画与猎隼之眼收拢同步进行。
  const entering = phase === "transition" || fromWelcome;

  return (
    <>
      {welcomeVisible ? (
        <WelcomeScreen onEnterStart={handleEnterStart} onEntered={handleEntered} />
      ) : null}
      {appVisible ? <AppLayout fromWelcome={fromWelcome} entering={entering} /> : null}
    </>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <AccountProvider>
          <PetProvider>
            <Suspense fallback={<BootLoader />}>
              <Routes>
                <Route path="/login" element={<LoginRoute />} />
                <Route element={<AuthGate />}>
                  <Route path="/" element={<AgentPage />} />
                  <Route path="/agent" element={<AgentPage />} />
                  <Route element={<RequireUser />}>
                    <Route path="/workspace" element={<WorkspacePage />} />
                    <Route path="/scans" element={<ScansPage />} />
                    <Route path="/scans/:scanId" element={<ScanDetailPage />} />
                    <Route path="/sources" element={<SourcesPage />} />
                    <Route path="/patches" element={<PatchesPage />} />
                    <Route path="/verification" element={<VerificationPage />} />
                    <Route path="/profile" element={<ProfilePage />} />
                    <Route path="/usage" element={<Navigate to="/profile" replace />} />
                    <Route path="/settings" element={<SettingsPage />} />
                  </Route>
                </Route>
                <Route path="*" element={<Navigate to="/agent" replace />} />
              </Routes>
            </Suspense>
          </PetProvider>
        </AccountProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
