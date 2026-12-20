import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { useAuth } from "../lib/context";
import { useAccount } from "../lib/account";
import { usePet } from "../lib/petRuntime";
import { pageForPath, rememberPage } from "../lib/resume";
import { useMediaQuery } from "../lib/useMediaQuery";
import { useResizableWidth } from "../lib/useResizableWidth";
import { useTableLabels } from "../lib/useTableLabels";
import { LayoutContext, type AgentBusyState } from "../lib/layoutContext";
import { RecentConversations } from "./RecentConversations";
import { UserAvatar } from "./UserAvatar";
import { VhLogo } from "./VhLogo";
import { AccountMenu } from "./AccountMenu";
import { MembershipModal } from "./MembershipModal";
import { MessagesCenter } from "./MessagesCenter";
import { FeedbackModal } from "./FeedbackModal";
import { PetPip } from "./PetPip";

const ICONS: Record<string, ReactNode> = {
  agent: (
    <>
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  workspace: <path d="M3 3h7v7H3zM14 3h7v4h-7zM14 10h7v7h-7zM3 13h7v4H3z" />,
  scans: <path d="M3 4h18v4H3zM3 11h18v4H3zM3 18h12v3H3z" />,
  sources: <path d="M4 3h10l6 6v12H4zM14 3v6h6" />,
  patches: <path d="M12 3v6m0 0 3-3m-3 3L9 6M5 14h14v7H5z" />,
  verification: <path d="M4 5h16v14H4zM8 13l3 3 5-6" />,
};

function Icon({ name }: { name: string }) {
  return (
    <svg
      className="nav-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}

interface NavEntry {
  to: string;
  label: string;
  icon: string;
  badge?: number;
  end?: boolean;
}

/** 读取不受 CSS/GSAP 入场动画 transform 影响的布局坐标，让宠物直接贴靠菜单最终位置。 */
function layoutRect(el: HTMLElement) {
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = el;
  while (node) {
    left += node.offsetLeft;
    top += node.offsetTop;
    if (window.getComputedStyle(node).position === "fixed") break;
    const parent = node.offsetParent as HTMLElement | null;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      left -= parent.scrollLeft;
      top -= parent.scrollTop;
    }
    node = parent;
  }
  return {
    left: left - window.scrollX,
    top: top - window.scrollY,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

export function AppLayout({
  fromWelcome = false,
  entering = false,
}: {
  fromWelcome?: boolean;
  entering?: boolean;
}) {
  const { user, logout } = useAuth();
  const { t, prefs, overview: accountOverview, unread } = useAccount();
  const { sessionHidden, floating, floatingPos, moving, petDragging } = usePet();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useTableLabels();

  const isCompact = useMediaQuery("(max-width: 959px)");
  const isRail = useMediaQuery("(max-width: 1199px)");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [mobileTitle, setMobileTitle] = useState<string | null>(null);
  const [agentBusy, setAgentBusy] = useState<AgentBusyState | null>(null);
  const [accountInitialFocus, setAccountInitialFocus] = useState<"first" | "last">("first");
  const sidebarAccountRef = useRef<HTMLDivElement | null>(null);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const topbarTriggerRef = useRef<HTMLButtonElement | null>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sidebarPetSlotRef = useRef<HTMLDivElement | null>(null);
  const sheetPetSlotRef = useRef<HTMLDivElement | null>(null);
  const menuPetSlotRef = useRef<HTMLDivElement | null>(null);
  const [petLayer, setPetLayer] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    variant: "perch" | "rail" | "menu" | "sheet" | "floating";
  } | null>(null);
  const draggedFromAccountRef = useRef(false);
  const petDraggingPrevRef = useRef(false);

  const overviewStaggerRef = useRef(Math.floor(Math.random() * 5_000));
  const overviewEnabled = Boolean(user) && (!isCompact || drawerOpen);
  const overview = useQuery({
    queryKey: ["overview"],
    queryFn: api.overview,
    enabled: overviewEnabled,
    refetchInterval: overviewEnabled ? () => 60_000 + overviewStaggerRef.current : false,
    refetchIntervalInBackground: false,
    staleTime: 45_000,
  });
  const data = overview.data;

  // 前台业务页成功显示时记录最近位置，供下次冷启动直接恢复。
  useEffect(() => {
    if (!user) return;
    if (document.visibilityState !== "visible") return;
    const page = pageForPath(location.pathname);
    if (page) rememberPage(user.id, page);
  }, [user, location.pathname]);

  useEffect(() => {
    setAgentBusy(null);
  }, [user?.id]);

  const sidebar = useResizableWidth({
    initial: 236,
    min: 190,
    max: 360,
    storageKey: "vh.sidebarWidth",
    responsiveInitial: (viewport) => (viewport >= 1440 ? 236 : 212),
    maxForViewport: (viewport) => Math.max(190, Math.min(360, viewport - 520)),
  });

  const closeAccount = useCallback((restoreFocus = true) => {
    setAccountOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        const target = lastTriggerRef.current;
        if (target && document.contains(target)) target.focus();
        else topbarTriggerRef.current?.focus();
      });
    }
  }, []);

  const openAccount = useCallback(
    (source: "sidebar" | "topbar" | "drawer", edge: "first" | "last" = "first") => {
      if (source === "sidebar") lastTriggerRef.current = accountTriggerRef.current;
      else if (source === "topbar") lastTriggerRef.current = topbarTriggerRef.current;
      else lastTriggerRef.current = drawerTriggerRef.current;
      setAccountInitialFocus(edge);
      if (source === "drawer") setDrawerOpen(false);
      setAccountOpen(true);
    },
    [],
  );

  const toggleAccount = useCallback(
    (source: "sidebar" | "topbar" | "drawer", edge: "first" | "last" = "first") => {
      if (accountOpen) closeAccount(true);
      else openAccount(source, edge);
    },
    [accountOpen, closeAccount, openAccount],
  );

  // 切回宽屏时收起移动端抽屉，不覆盖桌面宽度偏好；宠物在窄屏也允许自由停留。
  useEffect(() => {
    if (!isCompact) setDrawerOpen(false);
  }, [isCompact]);

  // 主宠物实例统一由固定浮层承载，按优先级跟随账户面板、放飞位置或侧栏栖位。
  const petVisible = prefs.pet_visible && !sessionHidden;
  useLayoutEffect(() => {
    if (!petVisible) {
      setPetLayer(null);
      return;
    }
    let cancelled = false;
    const measure = () => {
      if (cancelled) return;
      if (floating && (petDragging || draggedFromAccountRef.current)) {
        setPetLayer({
          left: floatingPos.x,
          top: floatingPos.y,
          width: 64,
          height: 64,
          variant: "floating",
        });
        return;
      }
      if (isCompact) {
        if (accountOpen) {
          const slot = sheetPetSlotRef.current;
          const rect = slot ? layoutRect(slot) : null;
          if (rect) {
            setPetLayer({
              left: rect.left + (rect.width - 64) / 2,
              top: rect.top + Math.max(0, (rect.height - 64) / 2),
              width: 64,
              height: 64,
              variant: "sheet",
            });
            return;
          }
        }
        if (floating) {
          setPetLayer({
            left: floatingPos.x,
            top: floatingPos.y,
            width: 64,
            height: 64,
            variant: "floating",
          });
          return;
        }
        setPetLayer(null);
        return;
      }
      if (accountOpen) {
        const slot = menuPetSlotRef.current;
        const rect = slot ? layoutRect(slot) : null;
        if (!rect) {
          setPetLayer(null);
          return;
        }
        setPetLayer({
          left: rect.left + (rect.width - 64) / 2,
          top: rect.top + Math.max(0, (rect.height - 64) / 2),
          width: 64,
          height: 64,
          variant: "menu",
        });
        return;
      }
      if (floating) {
        setPetLayer({
          left: floatingPos.x,
          top: floatingPos.y,
          width: 64,
          height: 64,
          variant: "floating",
        });
        return;
      }
      const slot = sidebarPetSlotRef.current;
      const rect = slot ? layoutRect(slot) : null;
      if (!rect) {
        setPetLayer(null);
        return;
      }
      const size = isRail ? 44 : 64;
      setPetLayer({
        left: rect.left + (rect.width - size) / 2,
        top: rect.top + (rect.height - size) / 2,
        width: size,
        height: size,
        variant: isRail ? "rail" : "perch",
      });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    // 账户菜单切换子视图时高度会变化，菜单底部固定会导致顶部插槽移动，需要重新测量。
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      const slot = isCompact ? sheetPetSlotRef.current : menuPetSlotRef.current;
      const targets = new Set<Element>();
      if (slot) {
        targets.add(slot);
        if (slot.parentElement) targets.add(slot.parentElement);
        const container = slot.closest(isCompact ? ".account-sheet" : ".account-menu-v2");
        if (container) targets.add(container);
      }
      if (targets.size) {
        observer = new ResizeObserver(() => measure());
        targets.forEach((target) => observer?.observe(target));
      }
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [
    petVisible,
    isCompact,
    accountOpen,
    isRail,
    sidebar.width,
    floating,
    floatingPos,
    petDragging,
    location.pathname,
  ]);

  useEffect(() => {
    setDrawerOpen(false);
    setAccountOpen(false);
  }, [location.pathname, location.search]);

  // 打开移动端抽屉时收起账号面板，避免两个浮层叠加。
  useEffect(() => {
    if (drawerOpen) setAccountOpen(false);
  }, [drawerOpen]);

  // 拖动结束后再收起账号面板，避免拖动中卸载面板导致指针捕获丢失。
  useEffect(() => {
    if (petDragging) {
      if (!petDraggingPrevRef.current) draggedFromAccountRef.current = accountOpen;
      petDraggingPrevRef.current = true;
      return;
    }
    petDraggingPrevRef.current = false;
    if (draggedFromAccountRef.current) {
      draggedFromAccountRef.current = false;
      closeAccount(false);
    }
  }, [petDragging, accountOpen, closeAccount]);

  // 桌面/图标栏账号菜单：点击外部关闭。
  useEffect(() => {
    if (!accountOpen || isCompact) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-pip-root]")) return;
      if (!sidebarAccountRef.current?.contains(event.target as Node)) closeAccount(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [accountOpen, isCompact, closeAccount]);

  // 移动端底部账号面板：Tab 焦点限制在面板内，关闭后恢复焦点。
  useEffect(() => {
    if (!isCompact || !accountOpen) return;
    const sheet = sheetRef.current;
    const focusables = () =>
      Array.from(
        sheet?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.offsetParent !== null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeAccount(true);
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !sheet?.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !sheet?.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [isCompact, accountOpen, closeAccount]);

  // 移动端抽屉：Escape 关闭、焦点移入并限制在抽屉内、关闭后恢复焦点。
  useEffect(() => {
    if (!drawerOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = drawerRef.current;
    const focusable = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.offsetParent !== null);
    const first = focusable()[0];
    (first ?? panel)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawerOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusable();
      if (!elements.length) return;
      const firstEl = elements[0];
      const lastEl = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === firstEl) {
        event.preventDefault();
        lastEl.focus();
      } else if (!event.shiftKey && document.activeElement === lastEl) {
        event.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [drawerOpen]);

  // 设置快捷键 Ctrl + ,（macOS 同时支持 ⌘ + ,）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key !== ",") return;
      event.preventDefault();
      setAccountOpen(false);
      setDrawerOpen(false);
      if (user) navigate("/settings");
      else navigate("/login", { state: { from: "/settings" } });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [user, navigate]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setAccountOpen(false);
  }, []);

  const onRoot = location.pathname === "/";
  const workspaceNav: NavEntry[] = [
    { to: onRoot ? "/" : "/agent", label: t("nav.agent"), icon: "agent", end: true },
    { to: "/workspace", label: t("nav.workspace"), icon: "workspace", badge: data?.findings_open, end: true },
  ];
  const auditNav: NavEntry[] = [
    { to: "/scans", label: t("nav.scans"), icon: "scans", badge: data?.scans },
    { to: "/sources", label: t("nav.sources"), icon: "sources", badge: data?.sources },
  ];
  const fixNav: NavEntry[] = [
    { to: "/patches", label: t("nav.patches"), icon: "patches", badge: data?.patches_pending },
    { to: "/verification", label: t("nav.verification"), icon: "verification" },
  ];

  const navWidth = isCompact ? 0 : isRail ? 64 : sidebar.width;
  const page = pageForPath(location.pathname);
  const pageTitle = page ? t(`nav.${page}`) : "VulnHunter AI";

  const displayName = user ? user.name?.trim() || user.email.split("@")[0] : t("menu.guest_title");
  const fromPath = location.pathname + location.search;
  const tier = accountOverview?.tier ?? "free";

  const focusMenuEdge = (edge: "first" | "last") => {
    window.requestAnimationFrame(() => {
      const scope = isCompact ? sheetRef.current : sidebarAccountRef.current;
      const items = scope?.querySelectorAll<HTMLElement>("[data-menu-item]");
      if (!items?.length) return;
      (edge === "first" ? items[0] : items[items.length - 1]).focus();
    });
  };

  const handleTriggerKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    source: "sidebar" | "topbar" | "drawer",
  ) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const edge = event.key === "ArrowDown" ? "first" : "last";
    if (!accountOpen) {
      openAccount(source, edge);
    } else {
      focusMenuEdge(edge);
    }
  };

  const handleLogout = () => {
    setAccountOpen(false);
    setDrawerOpen(false);
    queryClient.clear();
    logout();
    navigate("/login", { replace: true });
  };

  const goLogin = (mode: "login" | "register" = "login") => {
    setAccountOpen(false);
    setDrawerOpen(false);
    navigate("/login", { state: { from: fromPath, mode } });
  };

  const goFromMenu = (to: string) => {
    setAccountOpen(false);
    navigate(to);
  };

  const triggerContent = (
    <>
      <span className="account-trigger-avatar">
        <UserAvatar user={user} size="sm" guest={!user} />
        {user && unread.total > 0 ? <i className="account-trigger-unread" aria-hidden="true" /> : null}
      </span>
      <span className="account-trigger-meta">
        <span className="account-trigger-name">{displayName}</span>
        {user ? (
          <span className="account-trigger-sub">
            <span className="acct-email" title={user.email}>{user.email}</span>
            <span className={`acct-tier acct-tier--${tier}`}>{t(`tier.${tier}`)}</span>
          </span>
        ) : (
          <span className="account-trigger-sub account-trigger-sub--guest">{t("menu.guest_sub")}</span>
        )}
      </span>
      <svg className="account-trigger-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 15l6-6 6 6" />
      </svg>
    </>
  );

  const accountMenu = (
    <AccountMenu
      variant={isCompact ? "sheet" : "popup"}
      onClose={() => closeAccount(true)}
      onLogout={handleLogout}
      onLogin={goLogin}
      onNavigate={goFromMenu}
      initialFocus={accountInitialFocus}
      showPetSlot={!isCompact && petVisible}
      petSlotRef={menuPetSlotRef}
    />
  );

  const renderNavigation = (recent: ReactNode) => (
    <>
      <div className="brand">
        <VhLogo className="brand-logo" />
        <span className="brand-name">VulnHunter AI</span>
      </div>
      <nav className="nav-scroll" aria-label={t("nav.main")}>
        <NavGroup label={t("nav.group.workspace")} items={workspaceNav} onNavigate={closeDrawer} />
        <NavGroup label={t("nav.group.audit")} items={auditNav} onNavigate={closeDrawer} />
        <NavGroup label={t("nav.group.fix")} items={fixNav} onNavigate={closeDrawer} />
        {recent}
      </nav>
      <div className="sidebar-footer">
        {!isCompact && petVisible ? (
          <div ref={sidebarPetSlotRef} className="sidebar-pet-slot" aria-hidden="true" />
        ) : null}
        {isCompact ? (
          <button
            ref={drawerTriggerRef}
            type="button"
            className="account-trigger account-trigger--drawer"
            onClick={() => openAccount("drawer")}
            onKeyDown={(event) => handleTriggerKeyDown(event, "drawer")}
            aria-haspopup="menu"
            aria-expanded={accountOpen}
            aria-controls="account-menu"
          >
            {triggerContent}
          </button>
        ) : (
          <div className="sidebar-account-wrap" ref={sidebarAccountRef}>
            <button
              ref={accountTriggerRef}
              type="button"
              className={`account-trigger ${accountOpen ? "is-open" : ""} ${user ? "" : "is-guest"}`}
              onClick={() => toggleAccount("sidebar")}
              onKeyDown={(event) => handleTriggerKeyDown(event, "sidebar")}
              aria-haspopup="menu"
              aria-expanded={accountOpen}
              aria-controls="account-menu"
              title={user ? `${user.email} · ${t("menu.open_account")}` : t("menu.open_guest")}
            >
              {triggerContent}
            </button>
            {accountOpen ? accountMenu : null}
          </div>
        )}
      </div>
    </>
  );

  return (
    <>
      <div
        className="app-shell"
        data-nav={isCompact ? "compact" : isRail ? "rail" : "desktop"}
        data-enter={entering ? "true" : undefined}
        style={{ "--sidebar-width": `${navWidth || 236}px` } as CSSProperties}
      >
        {!isCompact ? (
          <aside className="sidebar" aria-label={t("nav.main")}>
            {renderNavigation(
              <RecentConversations variant={isRail ? "rail" : "sidebar"} agentBusy={agentBusy} />,
            )}
            {!isRail ? (
              <div
                className={`sidebar-resizer ${sidebar.dragging ? "dragging" : ""}`}
                role="separator"
                aria-orientation="vertical"
                aria-label={t("sidebar.resize_aria")}
                title={t("sidebar.resize_title")}
                tabIndex={0}
                onPointerDown={sidebar.onPointerDown}
                onKeyDown={sidebar.onKeyDown}
                onDoubleClick={sidebar.reset}
              />
            ) : null}
          </aside>
        ) : null}

        <div className="app-main-col">
          {isCompact ? (
            <header className="mobile-topbar">
              <button
                type="button"
                className="mobile-menu-btn"
                onClick={() => setDrawerOpen(true)}
                aria-label={t("nav.open")}
                aria-expanded={drawerOpen}
                aria-controls="mobile-nav-drawer"
              >
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                  <path d="M4 7h16M4 12h16M4 17h16" />
                </svg>
              </button>
              <span className="mobile-topbar-title">{mobileTitle || pageTitle}</span>
              <button
                ref={topbarTriggerRef}
                type="button"
                className="mobile-topbar-account"
                aria-label={user ? t("menu.open_account") : t("menu.open_guest")}
                aria-haspopup="menu"
                aria-expanded={accountOpen}
                aria-controls="account-menu"
                onClick={() => toggleAccount("topbar")}
                onKeyDown={(event) => handleTriggerKeyDown(event, "topbar")}
              >
                <span className="account-trigger-avatar">
                  <UserAvatar user={user} size="sm" guest={!user} />
                  {user && unread.total > 0 ? <i className="account-trigger-unread" aria-hidden="true" /> : null}
                </span>
              </button>
            </header>
          ) : null}

          <div className="main">
            <LayoutContext.Provider
              value={{ sidebarWidth: navWidth, mobileTitle, setMobileTitle, agentBusy, setAgentBusy }}
            >
              <Outlet context={{ fromWelcome }} />
            </LayoutContext.Provider>
          </div>
        </div>

        {isCompact && drawerOpen ? (
          <div
            className="nav-drawer-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setDrawerOpen(false);
            }}
          >
            <aside
              id="mobile-nav-drawer"
              ref={drawerRef}
              className="nav-drawer"
              role="dialog"
              aria-modal="true"
              aria-label={t("nav.drawer")}
              tabIndex={-1}
            >
              <button
                type="button"
                className="nav-drawer-close"
                onClick={() => setDrawerOpen(false)}
                aria-label={t("nav.close")}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                  <path d="M5 5l14 14M19 5 5 19" />
                </svg>
              </button>
              {renderNavigation(
                <RecentConversations
                  variant="drawer"
                  agentBusy={agentBusy}
                  onNavigate={closeDrawer}
                />,
              )}
            </aside>
          </div>
        ) : null}
      </div>

      {isCompact && accountOpen ? (
        <div className="account-sheet-layer">
          <div
            className="account-sheet-backdrop"
            aria-hidden="true"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeAccount(true);
            }}
          />
          <div
            ref={sheetRef}
            className="account-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={user ? t("menu.account") : t("menu.guest_title")}
          >
            <div className="account-sheet-grip" aria-hidden="true" />
            {petVisible ? (
              <div ref={sheetPetSlotRef} className="account-sheet-pet" aria-hidden="true" />
            ) : null}
            {accountMenu}
          </div>
        </div>
      ) : null}

      {petLayer && petVisible
        ? createPortal(
            <div
              className={`pet-main-layer ${moving ? "is-moving" : ""} ${floating && petLayer.variant === "floating" ? "is-floating" : ""} ${petLayer.variant === "sheet" ? "is-sheet-docked" : ""}`}
              style={{
                left: petLayer.left,
                top: petLayer.top,
                width: petLayer.width,
                height: petLayer.height,
              }}
            >
              <PetPip variant={petLayer.variant} />
            </div>,
            document.body,
          )
        : null}

      <MembershipModal />
      <MessagesCenter onOpenAdmin={() => goFromMenu("/settings?section=admin")} />
      <FeedbackModal />
    </>
  );
}

function NavGroup({
  label,
  items,
  onNavigate,
}: {
  label: string;
  items: NavEntry[];
  onNavigate?: () => void;
}) {
  return (
    <div className="nav-group">
      <div className="nav-label">{label}</div>
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}
          end={Boolean(item.end)}
          title={item.label}
          aria-label={item.label}
          onClick={onNavigate}
        >
          <Icon name={item.icon} />
          <span className="nav-text">{item.label}</span>
          {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
        </NavLink>
      ))}
    </div>
  );
}
