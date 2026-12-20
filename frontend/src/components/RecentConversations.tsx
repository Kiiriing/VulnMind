import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import { useAuth, useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { isTerminalStatus } from "../lib/agent/model";
import {
  AGENT_SESSIONS_EVENT,
  SESSION_NAME_MAX,
  clearSessionActiveScan,
  commitAgentStore,
  countGraphemes,
  isBlankSession,
  isPinnedSession,
  normalizeSessionName,
  prepareAgentOwner,
  readAgentSnapshot,
  readAgentStore,
  removeSessionFromStore,
  renameSession,
  resolveSessionTitle,
  sessionTime,
  setSessionPinned,
  splitRecentSessions,
  type AgentSession,
} from "../lib/agent/session";
import type { AgentBusyState } from "../lib/layoutContext";
import { DialogShell } from "./Modal";

type RecentVariant = "sidebar" | "drawer" | "rail";

interface RecentConversationsProps {
  variant?: RecentVariant;
  agentBusy?: AgentBusyState | null;
  onNavigate?: () => void;
}

type MenuAnchor = { left: number; top: number; right: number; bottom: number };
type MenuSource = "pointer" | "button" | "keyboard";

type RecentMenuState = {
  sessionId: string;
  anchor: MenuAnchor;
  source: MenuSource;
  trigger: HTMLElement | null;
};

type DeleteTarget = {
  id: string;
  title: string;
  pinned: boolean;
  hasDraft: boolean;
  hasPendingAuth: boolean;
  activeScanId: string | null;
  isCurrent: boolean;
};

function PinIcon() {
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
      <path d="M9 4h6l-1 6 3 3H7l3-3z" />
      <path d="M12 13v7" />
    </svg>
  );
}

function ChatIcon() {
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
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12h5" />
    </svg>
  );
}

function RecentClockIcon() {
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
      <path d="M4 12a8 8 0 1 0 2.3-5.6" />
      <path d="M4 4v4h4" />
      <path d="M12 8v4l3 2" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="19" cy="12" r="1.5" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M5 5l14 14M19 5 5 19" />
    </svg>
  );
}

function findRowById(id: string): HTMLElement | null {
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-recent-id]"));
  return rows.find((row) => row.dataset.recentId === id) ?? null;
}

function focusRowTrigger(id: string) {
  const row = findRowById(id);
  if (!row) return;
  const target = row.querySelector<HTMLElement>(".nav-recent-more, .nav-recent-main");
  if (!target) return;
  target.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
}

function RecentMenu({
  session,
  anchor,
  source,
  trigger,
  deleteReason,
  onClose,
  onPin,
  onRename,
  onDelete,
}: {
  session: AgentSession;
  anchor: MenuAnchor;
  source: MenuSource;
  trigger: HTMLElement | null;
  deleteReason: string;
  onClose: (restoreFocus?: boolean) => void;
  onPin: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { t } = useAccount();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const pinned = isPinnedSession(session);

  // 视口坐标定位：右侧放不下向左展开，底部放不下向上展开，距边缘至少 8px。
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;
    const offset = 4;
    let left: number;
    let top: number;
    if (source === "button") {
      left = anchor.right - rect.width;
      top = anchor.bottom + offset;
    } else if (source === "keyboard") {
      left = anchor.left;
      top = anchor.bottom + offset;
    } else {
      left = anchor.left;
      top = anchor.top;
    }
    if (left + rect.width > vw - gap) {
      left = source === "pointer" ? anchor.left - rect.width : vw - rect.width - gap;
    }
    if (left < gap) left = gap;
    if (top + rect.height > vh - gap) {
      top = source === "pointer" ? anchor.top - rect.height : anchor.top - rect.height - offset;
    }
    if (top < gap) top = gap;
    setPos({ left: Math.round(left), top: Math.round(top) });
  }, [anchor, source]);

  // 打开后聚焦第一项。
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // 点击外部、列表滚动或窗口变化时关闭。
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target)) return;
      if (trigger && trigger.contains(target)) return;
      onClose(false);
    };
    const onViewportChange = () => onClose(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [onClose, trigger]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const enabled = items.filter((el) => el.getAttribute("aria-disabled") !== "true");
    if (!enabled.length) return;
    const current = document.activeElement as HTMLElement | null;
    let index = enabled.findIndex((el) => el === current);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      index = index < 0 ? 0 : (index + 1) % enabled.length;
      enabled[index]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      index = index < 0 ? enabled.length - 1 : (index - 1 + enabled.length) % enabled.length;
      enabled[index]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      enabled[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      enabled[enabled.length - 1]?.focus();
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      id="recent-session-menu"
      className="recent-menu"
      role="menu"
      aria-label={t("nav.recent.menu")}
      style={{
        left: pos ? `${pos.left}px` : "0px",
        top: pos ? `${pos.top}px` : "0px",
        visibility: pos ? "visible" : "hidden",
      }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="recent-menu-item"
        onClick={onPin}
      >
        {pinned ? t("nav.recent.unpin") : t("nav.recent.pin")}
      </button>
      <button type="button" role="menuitem" className="recent-menu-item" onClick={onRename}>
        {t("nav.recent.rename")}
      </button>
      <div className="recent-menu-divider" role="separator" />
      <button
        type="button"
        role="menuitem"
        className={`recent-menu-item recent-menu-danger${deleteReason ? " is-disabled" : ""}`}
        aria-disabled={deleteReason ? "true" : undefined}
        title={deleteReason || undefined}
        onClick={() => {
          if (deleteReason) return;
          onDelete();
        }}
      >
        <span>{t("nav.recent.delete")}</span>
        {deleteReason ? <span className="recent-menu-reason">{deleteReason}</span> : null}
      </button>
    </div>,
    document.body,
  );
}

export function RecentConversations({
  variant = "sidebar",
  agentBusy = null,
  onNavigate,
}: RecentConversationsProps) {
  const { user } = useAuth();
  const { t } = useAccount();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [currentId, setCurrentId] = useState("");
  const [menu, setMenu] = useState<RecentMenuState | null>(null);
  const menuTriggerRef = useRef<HTMLElement | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const railTriggerRef = useRef<HTMLButtonElement | null>(null);
  const railPopRef = useRef<HTMLDivElement | null>(null);
  const [railPos, setRailPos] = useState<{ left: number; top: number }>({ left: 72, top: 80 });

  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameOriginal, setRenameOriginal] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameSaveError, setRenameSaveError] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleteCheck, setDeleteCheck] = useState<"idle" | "checking" | "blocked" | "unknown">("idle");
  const [deleteBlockReason, setDeleteBlockReason] = useState("");
  const deleteCheckSeq = useRef(0);

  // 与 Agent 页面、其他标签页内视图共用同一份浏览器会话记录。
  useEffect(() => {
    if (!user) {
      setSessions([]);
      setCurrentId("");
      return;
    }
    prepareAgentOwner(user.id);
    const refresh = () => {
      const store = readAgentStore();
      setSessions((store?.sessions ?? []).filter((item) => !isBlankSession(item)));
      setCurrentId(store?.currentId ?? "");
    };
    refresh();
    window.addEventListener(AGENT_SESSIONS_EVENT, refresh);
    return () => window.removeEventListener(AGENT_SESSIONS_EVENT, refresh);
  }, [user, location.pathname, location.search]);

  // 路由、账号变化时关闭浮层并作废待处理的异步检查。
  useEffect(() => {
    setMenu(null);
    setRailOpen(false);
  }, [location.pathname, location.search, user?.id]);

  useEffect(() => {
    deleteCheckSeq.current += 1;
    setMenu(null);
    setRailOpen(false);
    setRenameId(null);
    setRenameSaving(false);
    setRenameSaveError("");
    setDeleteOpen(false);
    setDeleting(false);
    setDeleteError("");
    setDeleteCheck("idle");
    setDeleteBlockReason("");
  }, [user?.id]);

  useEffect(() => {
    if (menu && !sessions.some((item) => item.id === menu.sessionId)) setMenu(null);
  }, [sessions, menu]);

  // 图标栏浮层打开时，点击外部、Esc 或窗口尺寸变化就关闭。
  useEffect(() => {
    if (!railOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (railPopRef.current?.contains(target)) return;
      if (railTriggerRef.current?.contains(target)) return;
      if (target.closest(".recent-menu")) return;
      setRailOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || menu) return;
      setRailOpen(false);
      railTriggerRef.current?.focus();
    };
    const onResize = () => setRailOpen(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [railOpen, menu]);

  const groups = useMemo(() => splitRecentSessions(sessions), [sessions]);
  const orderedIds = useMemo(
    () => [...groups.pinned, ...groups.normal].map((item) => item.id),
    [groups],
  );
  const isAgentRoute = location.pathname === "/agent" || location.pathname === "/";
  const menuSession = menu ? sessions.find((item) => item.id === menu.sessionId) : undefined;

  const closeMenu = useCallback((restoreFocus = false) => {
    const trigger = menuTriggerRef.current;
    setMenu(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        if (trigger && document.contains(trigger)) trigger.focus();
        else if (menuTriggerRef.current && document.contains(menuTriggerRef.current)) {
          menuTriggerRef.current.focus();
        }
      });
    }
  }, []);

  const focusRowAfter = (id: string) => {
    window.requestAnimationFrame(() => focusRowTrigger(id));
  };

  const focusNeighbor = (remainingIds: string[], index: number) => {
    if (!remainingIds.length) {
      if (variant === "rail") {
        setRailOpen(false);
        railTriggerRef.current?.focus();
        return;
      }
      const fallback = document.querySelector<HTMLElement>(
        '.nav-scroll a[href="/agent"], .nav-scroll a[href="/"]',
      );
      fallback?.focus();
      return;
    }
    const targetIndex = Math.min(Math.max(index, 0), remainingIds.length - 1);
    const row = findRowById(remainingIds[targetIndex]);
    const main = row?.querySelector<HTMLElement>(".nav-recent-main");
    if (main) {
      main.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
      return;
    }
    const fallbackRow = remainingIds.map(findRowById).find(Boolean);
    fallbackRow?.querySelector<HTMLElement>(".nav-recent-main")?.focus();
  };

  const openSession = (item: AgentSession) => {
    if (!user) return;
    const store = readAgentStore();
    if (!store || !store.sessions.some((session) => session.id === item.id)) {
      toast.push(t("nav.recent.missing"), "error");
      return;
    }
    const params = new URLSearchParams(location.search);
    const alreadyOpen =
      location.pathname === "/agent" && currentId === item.id && !params.get("session");
    if (store.currentId !== item.id) commitAgentStore({ ...store, currentId: item.id });
    setMenu(null);
    setRailOpen(false);
    onNavigate?.();
    if (alreadyOpen) return;
    if (location.pathname === "/agent" && params.get("session") === item.id) return;
    navigate(`/agent?session=${encodeURIComponent(item.id)}`);
  };

  const openMenuAtPointer = (event: ReactMouseEvent<HTMLDivElement>, item: AgentSession) => {
    event.preventDefault();
    event.stopPropagation();
    const trigger =
      (event.target as HTMLElement | null)?.closest<HTMLElement>(".nav-recent-main") ??
      event.currentTarget.querySelector<HTMLElement>(".nav-recent-main");
    menuTriggerRef.current = trigger;
    setMenu({
      sessionId: item.id,
      anchor: { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY },
      source: "pointer",
      trigger,
    });
  };

  const toggleMoreMenu = (event: ReactMouseEvent<HTMLButtonElement>, item: AgentSession) => {
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget;
    if (menu?.sessionId === item.id && menu.source === "button") {
      closeMenu(false);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    menuTriggerRef.current = trigger;
    setMenu({
      sessionId: item.id,
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      source: "button",
      trigger,
    });
  };

  const onMainKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, item: AgentSession) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget;
    const rect = trigger.getBoundingClientRect();
    menuTriggerRef.current = trigger;
    setMenu({
      sessionId: item.id,
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      source: "keyboard",
      trigger,
    });
  };

  const handlePin = (item: AgentSession) => {
    closeMenu(false);
    const latest = readAgentStore()?.sessions.find((session) => session.id === item.id);
    if (!latest) {
      toast.push(t("nav.recent.missing"), "error");
      return;
    }
    const nextPinned = !isPinnedSession(latest);
    const result = setSessionPinned(item.id, nextPinned);
    if (result.missing) {
      toast.push(t("nav.recent.missing"), "error");
      return;
    }
    if (!result.ok) {
      toast.push(t("nav.recent.save_failed"), "error");
      return;
    }
    if (!result.changed) return;
    toast.push(nextPinned ? t("nav.recent.pinned") : t("nav.recent.unpinned"), "success");
    focusRowAfter(item.id);
  };

  const openRename = (item: AgentSession) => {
    closeMenu(false);
    const latest = readAgentStore()?.sessions.find((session) => session.id === item.id);
    if (!latest) {
      toast.push(t("nav.recent.missing"), "error");
      return;
    }
    const original = resolveSessionTitle(latest);
    setRenameId(latest.id);
    setRenameOriginal(original);
    setRenameValue(original);
    setRenameSaveError("");
    setRenameSaving(false);
  };

  const nameNormalized = normalizeSessionName(renameValue);
  const nameCount = countGraphemes(nameNormalized);
  const nameValidation = !nameNormalized
    ? t("nav.recent.name_empty")
    : nameCount > SESSION_NAME_MAX
      ? t("nav.recent.name_limit", { count: SESSION_NAME_MAX })
      : "";
  const nameUnchanged = nameNormalized === normalizeSessionName(renameOriginal);
  const canSaveName = !nameValidation && !nameUnchanged && !renameSaving;
  const renameErrorText = nameValidation || renameSaveError;

  useEffect(() => {
    if (!renameId) return;
    const frame = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [renameId]);

  const closeRename = () => {
    if (renameSaving) return;
    const id = renameId;
    setRenameId(null);
    setRenameSaveError("");
    if (id) focusRowAfter(id);
  };

  const submitRename = () => {
    if (!renameId || !canSaveName) return;
    const id = renameId;
    setRenameSaving(true);
    setRenameSaveError("");
    const result = renameSession(id, renameValue);
    if (result.missing) {
      setRenameSaving(false);
      setRenameId(null);
      toast.push(t("nav.recent.missing"), "error");
      return;
    }
    if (!result.ok) {
      setRenameSaving(false);
      const message = t("nav.recent.save_failed");
      setRenameSaveError(message);
      toast.push(message, "error");
      return;
    }
    setRenameSaving(false);
    setRenameId(null);
    if (result.changed) toast.push(t("nav.recent.renamed"), "success");
    focusRowAfter(id);
  };

  const openDelete = (item: AgentSession) => {
    closeMenu(false);
    const store = readAgentStore();
    const latest = store?.sessions.find((session) => session.id === item.id);
    if (!latest) {
      toast.push(t("nav.recent.missing"), "error");
      return;
    }
    if (agentBusy?.busy && agentBusy.sessionId === latest.id) return;
    const live = readAgentSnapshot();
    const isCurrent = store?.currentId === latest.id || agentBusy?.sessionId === latest.id;
    const liveMatches = Boolean(
      live && (live.sessionId === latest.id || (!live.sessionId && isCurrent)),
    );
    setDeleteTarget({
      id: latest.id,
      title: resolveSessionTitle(latest),
      pinned: isPinnedSession(latest),
      hasDraft: Boolean(liveMatches && live?.input?.trim()),
      hasPendingAuth: Boolean(latest.snapshot.pendingAuth),
      activeScanId: latest.snapshot.activeScanId,
      isCurrent,
    });
    setDeleteError("");
    setDeleting(false);
    setDeleteOpen(true);
    const seq = ++deleteCheckSeq.current;
    // 按需确认关联任务状态；已知终态即可删除，查询失败不永久禁用。
    if (latest.snapshot.activeScanId) {
      setDeleteCheck("checking");
      setDeleteBlockReason(t("nav.recent.delete_checking"));
      const scanId = latest.snapshot.activeScanId;
      api.scans
        .get(scanId)
        .then((scan) => {
          if (deleteCheckSeq.current !== seq) return;
          const status = (scan as { status?: string } | null)?.status;
          if (!status) {
            setDeleteCheck("unknown");
            setDeleteBlockReason(t("nav.recent.delete_status_unknown"));
          } else if (!isTerminalStatus(status)) {
            setDeleteCheck("blocked");
            setDeleteBlockReason(t("nav.recent.delete_running"));
          } else {
            setDeleteCheck("idle");
            setDeleteBlockReason("");
          }
        })
        .catch((error: unknown) => {
          if (deleteCheckSeq.current !== seq) return;
          if (error instanceof ApiError && error.status === 404) {
            // 关联任务已被删除：清理本地任务引用并允许删除对话，不能永久卡在“状态未知”。
            clearSessionActiveScan(latest.id, scanId);
            setDeleteTarget((current) =>
              current && current.id === latest.id ? { ...current, activeScanId: null } : current,
            );
            setDeleteCheck("idle");
            setDeleteBlockReason("");
            return;
          }
          setDeleteCheck("unknown");
          setDeleteBlockReason(t("nav.recent.delete_status_unknown"));
        });
    } else {
      setDeleteCheck("idle");
      setDeleteBlockReason("");
    }
  };

  const closeDelete = () => {
    if (deleting) return;
    deleteCheckSeq.current += 1;
    const id = deleteTarget?.id;
    setDeleteOpen(false);
    setDeleteCheck("idle");
    setDeleteBlockReason("");
    setDeleteError("");
    if (id) focusRowAfter(id);
  };

  const currentBusyOnTarget = Boolean(
    deleteTarget && agentBusy?.busy && agentBusy.sessionId === deleteTarget.id,
  );
  const deleteBusyReason = currentBusyOnTarget
    ? t("nav.recent.delete_blocked")
    : deleteCheck === "checking"
      ? t("nav.recent.delete_checking")
      : deleteCheck === "blocked" || deleteCheck === "unknown"
        ? deleteBlockReason
        : "";
  const deleteChecking = deleteCheck === "checking";

  const confirmDelete = () => {
    if (!deleteTarget || deleting || deleteChecking || deleteBusyReason) return;
    const id = deleteTarget.id;
    const order = orderedIds;
    const index = order.indexOf(id);
    const remainingIds = order.filter((itemId) => itemId !== id);
    const store = readAgentStore();
    if (!store || !store.sessions.some((session) => session.id === id)) {
      toast.push(t("nav.recent.missing"), "error");
      setDeleteOpen(false);
      window.requestAnimationFrame(() => focusNeighbor(remainingIds, index));
      return;
    }
    if (agentBusy?.busy && agentBusy.sessionId === id) {
      setDeleteBlockReason(t("nav.recent.delete_blocked"));
      return;
    }
    setDeleting(true);
    setDeleteError("");
    const result = removeSessionFromStore(id);
    setDeleting(false);
    if (result.missing) {
      toast.push(t("nav.recent.missing"), "error");
      setDeleteOpen(false);
      window.requestAnimationFrame(() => focusNeighbor(remainingIds, index));
      return;
    }
    if (!result.ok) {
      const message = t("nav.recent.save_failed");
      setDeleteError(message);
      toast.push(message, "error");
      return;
    }
    setDeleteOpen(false);
    toast.push(t("nav.recent.deleted"), "success");
    window.requestAnimationFrame(() => {
      if (variant === "rail" && sessions.length <= 1) {
        setRailOpen(false);
        railTriggerRef.current?.focus();
        return;
      }
      focusNeighbor(remainingIds, index);
    });
  };

  const menuDeleteReason =
    menuSession && agentBusy?.busy && agentBusy.sessionId === menuSession.id
      ? t("nav.recent.delete_blocked")
      : "";

  const renderRow = (item: AgentSession) => {
    const pinned = isPinnedSession(item);
    const title = resolveSessionTitle(item);
    const active = isAgentRoute && currentId === item.id;
    const menuOpen = menu?.sessionId === item.id;
    return (
      <div
        key={item.id}
        data-recent-id={item.id}
        className={`nav-recent-row${active ? " is-active" : ""}${menuOpen ? " is-menu-target" : ""}`}
        onContextMenu={(event) => openMenuAtPointer(event, item)}
      >
        <button
          type="button"
          className="nav-item nav-recent-main"
          aria-current={active ? "page" : undefined}
          aria-label={pinned ? `${title} ${t("nav.recent.pinned")}` : title}
          title={`${title} · ${sessionTime(item.updatedAt)}`}
          onClick={() => openSession(item)}
          onKeyDown={(event) => onMainKeyDown(event, item)}
        >
          {pinned ? <PinIcon /> : <ChatIcon />}
          <span className="nav-text">{title}</span>
        </button>
        <button
          type="button"
          className="nav-recent-more"
          aria-label={t("nav.recent.actions", { title })}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? "recent-session-menu" : undefined}
          title={t("nav.recent.actions", { title })}
          onClick={(event) => toggleMoreMenu(event, item)}
        >
          <MoreIcon />
        </button>
      </div>
    );
  };

  const recentList = !user || !sessions.length ? (
    <div className="nav-recent-empty">{t("nav.recent.empty")}</div>
  ) : (
    <>
      {groups.pinned.length ? (
        <div className="nav-recent-section">{groups.pinned.map(renderRow)}</div>
      ) : null}
      {groups.pinned.length && groups.normal.length ? (
        <div className="nav-recent-divider" role="separator" />
      ) : null}
      {groups.normal.length ? (
        <div className="nav-recent-section">{groups.normal.map(renderRow)}</div>
      ) : null}
    </>
  );

  const toggleRail = () => {
    if (railOpen) {
      setRailOpen(false);
      return;
    }
    const rect = railTriggerRef.current?.getBoundingClientRect();
    if (rect) {
      setRailPos({
        left: rect.right + 8,
        top: Math.max(8, Math.min(rect.top - 6, window.innerHeight - 420)),
      });
    }
    setRailOpen(true);
  };

  const overlays = (
    <>
      {menu && menuSession ? (
        <RecentMenu
          session={menuSession}
          anchor={menu.anchor}
          source={menu.source}
          trigger={menu.trigger}
          deleteReason={menuDeleteReason}
          onClose={closeMenu}
          onPin={() => handlePin(menuSession)}
          onRename={() => openRename(menuSession)}
          onDelete={() => openDelete(menuSession)}
        />
      ) : null}

      <DialogShell
        open={renameId !== null}
        onClose={closeRename}
        className="recent-dialog"
        labelledBy="recent-rename-title"
        initialFocusSelector="[data-autofocus]"
        dismissOnBackdrop={!renameSaving}
      >
        <form
          className="recent-dialog-form"
          onSubmit={(event) => {
            event.preventDefault();
            submitRename();
          }}
          noValidate
        >
          <div className="dialog-head">
            <div className="dialog-title-group">
              <h2 id="recent-rename-title">{t("nav.recent.rename_title")}</h2>
            </div>
            <button
              type="button"
              className="dialog-close"
              onClick={closeRename}
              disabled={renameSaving}
              aria-label={t("common.close")}
            >
              <CloseIcon />
            </button>
          </div>
          <div className="recent-dialog-body">
            <label className="form-field">
              <span className="form-label">{t("nav.recent.name_label")}</span>
              <input
                ref={renameInputRef}
                className={`agent-input${nameValidation ? " has-error" : ""}`}
                type="text"
                value={renameValue}
                onChange={(event) => {
                  setRenameValue(event.target.value);
                  if (renameSaveError) setRenameSaveError("");
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.nativeEvent as KeyboardEvent).isComposing
                  ) {
                    event.preventDefault();
                  }
                }}
                placeholder={t("nav.recent.name_label")}
                aria-invalid={Boolean(nameValidation)}
                aria-describedby="recent-rename-count recent-rename-error"
                data-autofocus
              />
            </label>
            <div className="recent-dialog-meta">
              <span
                id="recent-rename-count"
                className={`recent-name-count${nameCount > SESSION_NAME_MAX ? " is-over" : ""}`}
              >
                {t("nav.recent.name_count", { count: nameCount, max: SESSION_NAME_MAX })}
              </span>
            </div>
            {renameErrorText ? (
              <div id="recent-rename-error" className="field-error" role="alert">
                {renameErrorText}
              </div>
            ) : null}
            <div className="dialog-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={closeRename}
                disabled={renameSaving}
              >
                {t("common.cancel")}
              </button>
              <button type="submit" className="btn btn-primary" disabled={!canSaveName}>
                {renameSaving ? t("nav.recent.saving") : t("common.save")}
              </button>
            </div>
          </div>
        </form>
      </DialogShell>

      <DialogShell
        open={deleteOpen}
        onClose={closeDelete}
        className="recent-dialog"
        labelledBy="recent-delete-title"
        initialFocusSelector="[data-autofocus]"
        dismissOnBackdrop={!deleting}
      >
        <div className="dialog-head">
          <div className="dialog-title-group">
            <h2 id="recent-delete-title">{t("nav.recent.delete_title")}</h2>
          </div>
          <button
            type="button"
            className="dialog-close"
            onClick={closeDelete}
            disabled={deleting}
            aria-label={t("common.close")}
          >
            <CloseIcon />
          </button>
        </div>
        <div className="recent-dialog-body">
          <p className="recent-dialog-text">
            {t("nav.recent.delete_body", { title: deleteTarget?.title ?? "" })}
          </p>
          {deleteTarget?.pinned ? (
            <p className="recent-dialog-note">{t("nav.recent.delete_pinned")}</p>
          ) : null}
          {deleteTarget?.hasDraft ? (
            <p className="recent-dialog-note">{t("nav.recent.delete_draft")}</p>
          ) : null}
          {deleteTarget?.hasPendingAuth ? (
            <p className="recent-dialog-note">{t("nav.recent.delete_pending")}</p>
          ) : null}
          {deleteBusyReason ? (
            <p className="recent-dialog-block" role="status">
              {deleteBusyReason}
            </p>
          ) : null}
          {deleteError ? (
            <div className="recent-dialog-error" role="alert">
              {deleteError}
            </div>
          ) : null}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn btn-ghost"
              data-autofocus
              onClick={closeDelete}
              disabled={deleting}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={confirmDelete}
              disabled={deleting || deleteChecking || Boolean(deleteBusyReason)}
            >
              {deleting ? t("nav.recent.deleting") : t("nav.recent.delete_confirm")}
            </button>
          </div>
        </div>
      </DialogShell>
    </>
  );

  if (variant === "rail") {
    return (
      <>
        <div className="nav-group nav-group--recent nav-group--recent-rail">
          <button
            ref={railTriggerRef}
            type="button"
            className={`nav-item nav-recent-rail-trigger${railOpen ? " active" : ""}`}
            title={t("nav.group.recent")}
            aria-label={t("nav.group.recent")}
            aria-haspopup="dialog"
            aria-expanded={railOpen}
            onClick={toggleRail}
          >
            <RecentClockIcon />
          </button>
        </div>
        {railOpen
          ? createPortal(
              <div
                ref={railPopRef}
                className="recent-rail-pop"
                role="dialog"
                aria-label={t("nav.group.recent")}
                style={{ left: `${railPos.left}px`, top: `${railPos.top}px` }}
              >
                <div className="recent-rail-head">{t("nav.group.recent")}</div>
                {recentList}
              </div>,
              document.body,
            )
          : null}
        {overlays}
      </>
    );
  }

  return (
    <>
      <div className="nav-group nav-group--recent">
        <div className="nav-label">{t("nav.group.recent")}</div>
        {recentList}
      </div>
      {overlays}
    </>
  );
}
