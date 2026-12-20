import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { useAuth, useToast } from "../lib/context";
import { prefersReducedMotion, useAccount } from "../lib/account";
import { usePet } from "../lib/petRuntime";
import { ApiError } from "../api/client";
import { UserAvatar } from "./UserAvatar";
import { ClickSpark, CountUp } from "./reactbits";
import { formatPointsMultiplier } from "../lib/format";

type MenuView = "main" | "model";

interface AccountMenuProps {
  variant: "popup" | "sheet";
  onClose: () => void;
  onLogout: () => void;
  onLogin: (mode: "login" | "register") => void;
  onNavigate: (to: string) => void;
  initialFocus?: "first" | "last";
  showPetSlot?: boolean;
  petSlotRef?: React.RefObject<HTMLDivElement | null>;
}

function MenuIcon({ name, className = "" }: { name: string; className?: string }) {
  const paths: Record<string, ReactNode> = {
    account: (
      <>
        <circle cx="12" cy="8.2" r="3.6" />
        <path d="M5 20c1.4-3.2 4-4.8 7-4.8s5.6 1.6 7 4.8" />
      </>
    ),
    messages: (
      <>
        <path d="M4 5h16v11H9l-5 4z" />
        <path d="M8 9h8M8 12h5" />
      </>
    ),
    globe: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.6 2.6 3.9 5.7 3.9 9s-1.3 6.4-3.9 9c-2.6-2.6-3.9-5.7-3.9-9S9.4 5.6 12 3z" />
      </>
    ),
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
      </>
    ),
    moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5z" />,
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
      </>
    ),
    report: (
      <>
        <path d="M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-4 4z" />
        <path d="M12 8v4M12 14.5v.2" />
      </>
    ),
    logout: (
      <>
        <path d="M10 4H5v16h5" />
        <path d="M14 8l4 4-4 4M18 12H9" />
      </>
    ),
    calendar: (
      <>
        <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
        <path d="M8 3v4M16 3v4M3.5 10h17M8.5 14.5l2.4 2.4 4.6-4.8" />
      </>
    ),
    model: (
      <>
        <rect x="5" y="5" width="14" height="14" rx="3" />
        <path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
      </>
    ),
    chevronRight: <path d="M9 5l7 7-7 7" />,
    chevronLeft: <path d="M15 5l-7 7 7 7" />,
    check: <path d="M5 12.5l4.2 4.2L19 6.8" />,
    lock: (
      <>
        <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
        <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
      </>
    ),
    user: (
      <>
        <circle cx="12" cy="8.2" r="3.6" />
        <path d="M5 20c1.4-3.2 4-4.8 7-4.8s5.6 1.6 7 4.8" />
      </>
    ),
    spark: <path d="M12 2.5l2.2 6.3 6.3 2.2-6.3 2.2L12 19.5l-2.2-6.3L3.5 11l6.3-2.2z" />,
    close: <path d="M5 5l14 14M19 5 5 19" />,
  };
  return (
    <svg
      className={`am-icon ${className}`.trim()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

function Chevron({ dir = "right" }: { dir?: "right" | "left" }) {
  return (
    <svg className="am-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {dir === "right" ? <path d="M9 5l7 7-7 7" /> : <path d="M15 5l-7 7 7 7" />}
    </svg>
  );
}

export function AccountMenu({ variant, onClose, onLogout, onLogin, onNavigate, initialFocus = "first", showPetSlot = false, petSlotRef }: AccountMenuProps) {
  const { user } = useAuth();
  const {
    overview,
    unread,
    prefs,
    t,
    setLanguage,
    setThemePreference,
    togglePet,
    checkIn,
    switchModelSource,
    openMembership,
    openMessages,
    openFeedback,
  } = useAccount();
  const { sessionHidden, showPet } = usePet();
  const { push } = useToast();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const flyoutCloseTimer = useRef<number | null>(null);
  const [view, setView] = useState<MenuView>("main");
  const [checkinBusy, setCheckinBusy] = useState(false);
  const [modelBusy, setModelBusy] = useState<string>("");
  const [flyout, setFlyout] = useState<{
    kind: "language" | "theme";
    x: number;
    y: number;
  } | null>(null);
  const previousView = useRef<MenuView>("main");
  const reduced = prefersReducedMotion(prefs);

  const cancelFlyoutClose = useCallback(() => {
    if (flyoutCloseTimer.current !== null) {
      window.clearTimeout(flyoutCloseTimer.current);
      flyoutCloseTimer.current = null;
    }
  }, []);

  const scheduleFlyoutClose = useCallback(() => {
    cancelFlyoutClose();
    flyoutCloseTimer.current = window.setTimeout(() => setFlyout(null), 180);
  }, [cancelFlyoutClose]);

  useEffect(() => () => cancelFlyoutClose(), [cancelFlyoutClose]);

  useEffect(() => {
    const node = flyoutRef.current;
    if (!node) return;
    const stopPointerDown = (event: Event) => event.stopPropagation();
    node.addEventListener("pointerdown", stopPointerDown);
    return () => node.removeEventListener("pointerdown", stopPointerDown);
  }, [flyout]);

  const positionFlyout = (
    kind: "language" | "theme",
    target: HTMLElement,
  ): { kind: "language" | "theme"; x: number; y: number } => {
    const rect = target.getBoundingClientRect();
    const width = 208;
    const height = 132;
    let x = rect.right + 10;
    let y = Math.min(Math.max(8, rect.top - 4), window.innerHeight - height - 8);
    if (variant === "sheet") {
      x = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
      const above = rect.top - height - 8;
      y =
        above >= 8
          ? above
          : Math.min(Math.max(8, rect.bottom + 8), window.innerHeight - height - 8);
    } else if (x + width > window.innerWidth - 8) {
      x = Math.max(8, rect.left - width - 10);
    }
    return { kind, x, y };
  };

  const focusFlyoutFirstOption = () => {
    window.setTimeout(() => {
      flyoutRef.current?.querySelector<HTMLButtonElement>(".am-flyout-option")?.focus();
    }, 0);
  };

  const openFlyout = (
    kind: "language" | "theme",
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    cancelFlyoutClose();
    setFlyout(positionFlyout(kind, event.currentTarget));
  };

  const handleFlyoutClick = (
    kind: "language" | "theme",
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    event.stopPropagation();
    if (flyout?.kind === kind) {
      if (event.detail === 0) focusFlyoutFirstOption();
      return;
    }
    cancelFlyoutClose();
    setFlyout(positionFlyout(kind, event.currentTarget));
    if (event.detail === 0) focusFlyoutFirstOption();
  };

  const displayName = user ? user.name?.trim() || user.email.split("@")[0] : "";
  const tier = overview?.tier ?? "free";
  const points = overview?.points;
  const balance = points?.balance ?? 0;
  const checkedToday = Boolean(points?.checked_in_today);
  const model = overview?.model;
  const modelLabel = model
    ? model.effective_source === "personal"
      ? t("menu.model_personal")
      : model.effective_source === "builtin"
        ? model.builtin_model_name || t("menu.model_builtin")
        : t("menu.model_none")
    : "…";

  useGSAP(
    () => {
      if (reduced) return;
      const root = rootRef.current;
      if (!root) return;
      if (variant === "sheet") {
        gsap.fromTo(
          root,
          { y: 30, autoAlpha: 0 },
          { y: 0, autoAlpha: 1, duration: 0.34, ease: "power3.out", clearProps: "transform,opacity,visibility" },
        );
      }
      const reveals = root.querySelectorAll(".am-reveal");
      gsap.fromTo(
        reveals,
        { autoAlpha: 0, y: 6 },
        {
          autoAlpha: 1,
          y: 0,
          duration: 0.26,
          stagger: 0.018,
          ease: "power2.out",
          clearProps: "transform,opacity,visibility",
        },
      );
    },
    { scope: rootRef, dependencies: [] },
  );

  const focusFirst = useCallback(() => {
    window.requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>("[data-menu-item]")).filter(
        (el) => el.offsetParent !== null && !el.hasAttribute("disabled"),
      );
      (initialFocus === "last" ? items[items.length - 1] : items[0])?.focus();
    });
  }, [initialFocus]);

  const focusViewTrigger = useCallback((target: MenuView) => {
    window.requestAnimationFrame(() => {
      const node = rootRef.current?.querySelector<HTMLElement>(`[data-view-trigger="${target}"]`);
      node?.focus();
    });
  }, []);

  useEffect(() => {
    focusFirst();
  }, [focusFirst]);

  // 打开子视图时将焦点移到返回按钮，便于键盘逐层返回。
  useEffect(() => {
    if (view === "main") return;
    const timer = window.requestAnimationFrame(() => {
      const node = rootRef.current?.querySelector<HTMLElement>('[data-subview-back="true"]');
      node?.focus();
    });
    return () => window.cancelAnimationFrame(timer);
  }, [view]);

  // Esc 逐层返回；仅在主视图时关闭菜单并把焦点交还给触发器。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (flyout) {
        setFlyout(null);
        return;
      }
      if (view !== "main") {
        const target = previousView.current;
        setView("main");
        focusViewTrigger(target);
      } else {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [view, onClose, focusViewTrigger, flyout]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") {
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[data-menu-item]"),
    ).filter((el) => el.offsetParent !== null && !el.hasAttribute("disabled"));
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = current;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "ArrowDown") next = (current + 1) % items.length;
    else next = current <= 0 ? items.length - 1 : current - 1;
    items[next]?.focus();
  };

  const closeAndRun = (action: () => void) => {
    onClose();
    action();
  };

  const go = (path: string) => {
    onClose();
    onNavigate(path);
  };

  const openSubview = (next: MenuView) => {
    previousView.current = view;
    setFlyout(null);
    setView(next);
  };

  const handleCheckin = async () => {
    if (checkinBusy || checkedToday) return;
    setCheckinBusy(true);
    try {
      await checkIn();
    } catch (error) {
      push(error instanceof ApiError ? error.message : t("menu.checkin_failed"), "error");
    } finally {
      setCheckinBusy(false);
    }
  };

  const handleBuiltin = async (modelId: string, locked: boolean) => {
    if (locked) {
      closeAndRun(openMembership);
      return;
    }
    if (modelBusy) return;
    if (overview?.model.effective_source === "builtin" && overview.model.builtin_model_id === modelId) {
      return;
    }
    setModelBusy(modelId);
    try {
      await switchModelSource("builtin", modelId);
    } catch {
      // 错误提示已由账户上下文统一展示
    } finally {
      setModelBusy("");
    }
  };

  const handlePersonal = async () => {
    if (modelBusy) return;
    if (!overview?.model.personal_configured) {
      go("/settings?section=model");
      return;
    }
    if (overview.model.effective_source === "personal") return;
    setModelBusy("personal");
    try {
      await switchModelSource("personal");
    } catch {
      // 已统一提示
    } finally {
      setModelBusy("");
    }
  };

  const renderMain = () => {
    if (!user) {
      return (
        <>
          <div className="am-head am-reveal">
            <UserAvatar user={null} size="lg" guest />
            <div className="am-id">
              <span className="am-name">{t("menu.guest_title")}</span>
              <span className="am-email">{t("menu.guest_sub")}</span>
            </div>
          </div>
          <div className="am-group am-reveal">
            <button type="button" role="menuitem" data-menu-item className="am-primary-btn" onClick={() => onLogin("login")}>
              {t("menu.login")}
            </button>
            <button type="button" role="menuitem" data-menu-item className="am-secondary-btn" onClick={() => onLogin("register")}>
              {t("menu.register")}
            </button>
          </div>
          <p className="am-guest-note am-reveal">{t("menu.guest_note")}</p>
          <div className="am-divider" aria-hidden="true" />
          <div className="am-group am-reveal">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={flyout?.kind === "language"}
              data-menu-item
              data-view-trigger="language"
              className="am-row"
              onClick={(event) => handleFlyoutClick("language", event)}
              onMouseEnter={(event) => openFlyout("language", event)}
              onMouseLeave={scheduleFlyoutClose}
            >
              <MenuIcon name="globe" />
              <span className="am-row-label">{t("menu.language")}</span>
              <span className="am-row-meta">{prefs.language === "zh" ? "简体中文" : "English"}</span>
              <Chevron />
            </button>
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={flyout?.kind === "theme"}
              data-menu-item
              data-view-trigger="theme"
              className="am-row"
              onClick={(event) => handleFlyoutClick("theme", event)}
              onMouseEnter={(event) => openFlyout("theme", event)}
              onMouseLeave={scheduleFlyoutClose}
            >
              <MenuIcon name={prefs.theme === "light" ? "sun" : "moon"} />
              <span className="am-row-label">{t("menu.theme")}</span>
              <span className="am-row-meta">{prefs.theme === "light" ? t("menu.theme_light") : t("menu.theme_dark")}</span>
              <Chevron />
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={prefs.pet_visible && !sessionHidden}
              data-menu-item
              className="am-row"
              onClick={() => {
                if (sessionHidden) {
                  showPet();
                  if (!prefs.pet_visible) togglePet();
                } else {
                  togglePet();
                }
              }}
            >
              <MenuIcon name="spark" />
              <span className="am-row-label">{sessionHidden ? t("menu.pet_show") : t("menu.pet")}</span>
              <span className={`am-switch ${prefs.pet_visible && !sessionHidden ? "on" : ""}`} aria-hidden="true"><i /></span>
            </button>
          </div>
        </>
      );
    }

    return (
      <>
        <div className="am-head am-reveal">
          <UserAvatar user={user} size="lg" />
          <div className="am-id">
            <div className="am-name-line">
              <span className="am-name">{displayName}</span>
              <span className={`am-tier am-tier--${tier}`}>{t(`tier.${tier}`)}</span>
            </div>
            <span className="am-email" title={user.email}>{user.email}</span>
          </div>
          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="am-balance"
            aria-label={t("menu.points_aria", { points: balance })}
            onClick={() => go("/profile")}
          >
            <span className="am-balance-num"><CountUp to={balance} duration={0.7} /></span>
            <span className="am-balance-label">{t("menu.points")}</span>
          </button>
        </div>

        <button type="button" role="menuitem" data-menu-item className="am-upgrade am-reveal" onClick={() => closeAndRun(openMembership)}>
          <span className="am-upgrade-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6l8 7 8-7M6.5 19h11" />
            </svg>
          </span>
          <span className="am-upgrade-text">
            <strong>{t("menu.upgrade")}</strong>
            <span className="am-tier-pips" aria-hidden="true">
              <i className={tier === "free" ? "current" : ""}>F</i>
              <i className={tier === "plus" ? "current" : ""}>P</i>
              <i className={tier === "pro" ? "current" : ""}>P+</i>
            </span>
          </span>
          <Chevron />
        </button>

        <div className="am-group am-reveal">
          <ClickSpark className="am-spark-wrap" color="#e8a33d">
            <button
              type="button"
              role="menuitem"
              data-menu-item
              className={`am-row am-row--checkin ${checkedToday ? "is-done" : ""}`}
              disabled={checkedToday || checkinBusy}
              onClick={handleCheckin}
            >
              <MenuIcon name="calendar" />
              <span className="am-row-label">{checkedToday ? t("menu.checkin_done") : t("menu.checkin")}</span>
              <span className="am-checkin-reward">
                {checkedToday ? <MenuIcon name="check" className="am-checkin-check" /> : checkinBusy ? "…" : t("menu.checkin_reward", { reward: points?.reward ?? 50 })}
              </span>
            </button>
          </ClickSpark>
          <button
            type="button"
            role="menuitem"
            data-menu-item
            data-view-trigger="model"
            className="am-row"
            onClick={() => openSubview("model")}
          >
            <MenuIcon name="model" />
            <span className="am-row-label">{t("menu.model")}</span>
            <span className="am-row-meta am-row-meta--truncate">{modelLabel}</span>
            <Chevron />
          </button>
        </div>

        <div className="am-divider" aria-hidden="true" />

        <div className="am-group am-reveal">
          <button type="button" role="menuitem" data-menu-item className="am-row" onClick={() => go("/profile")}>
            <MenuIcon name="account" />
            <span className="am-row-label">{t("menu.account")}</span>
            <Chevron />
          </button>
          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="am-row"
            onClick={() => closeAndRun(() => openMessages("system"))}
          >
            <MenuIcon name="messages" />
            <span className="am-row-label">{t("menu.messages")}</span>
            {unread.total > 0 ? (
              <span className="am-badge" aria-label={`${unread.total} ${t("notifications.unread")}`}>
                {unread.total > 99 ? "99+" : unread.total}
              </span>
            ) : null}
          </button>
        </div>

        <div className="am-divider" aria-hidden="true" />

        <div className="am-group am-reveal">
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={flyout?.kind === "language"}
            data-menu-item
            data-view-trigger="language"
            className="am-row"
            onClick={(event) => handleFlyoutClick("language", event)}
            onMouseEnter={(event) => openFlyout("language", event)}
            onMouseLeave={scheduleFlyoutClose}
          >
            <MenuIcon name="globe" />
            <span className="am-row-label">{t("menu.language")}</span>
            <span className="am-row-meta">{prefs.language === "zh" ? "简体中文" : "English"}</span>
            <Chevron />
          </button>
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={flyout?.kind === "theme"}
            data-menu-item
            data-view-trigger="theme"
            className="am-row"
            onClick={(event) => handleFlyoutClick("theme", event)}
            onMouseEnter={(event) => openFlyout("theme", event)}
            onMouseLeave={scheduleFlyoutClose}
          >
            <MenuIcon name={prefs.theme === "light" ? "sun" : "moon"} />
            <span className="am-row-label">{t("menu.theme")}</span>
            <span className="am-row-meta">{prefs.theme === "light" ? t("menu.theme_light") : t("menu.theme_dark")}</span>
            <Chevron />
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={prefs.pet_visible && !sessionHidden}
            data-menu-item
            className="am-row"
            onClick={() => {
              if (sessionHidden) {
                showPet();
                if (!prefs.pet_visible) togglePet();
              } else {
                togglePet();
              }
            }}
          >
            <MenuIcon name="spark" />
            <span className="am-row-label">{sessionHidden ? t("menu.pet_show") : t("menu.pet")}</span>
            <span className={`am-switch ${prefs.pet_visible && !sessionHidden ? "on" : ""}`} aria-hidden="true"><i /></span>
          </button>
          <button type="button" role="menuitem" data-menu-item className="am-row" onClick={() => go("/settings")}>
            <MenuIcon name="settings" />
            <span className="am-row-label">{t("menu.settings")}</span>
            <kbd className="am-kbd">Ctrl + ,</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="am-row"
            onClick={() => closeAndRun(openFeedback)}
          >
            <MenuIcon name="report" />
            <span className="am-row-label">{t("menu.report")}</span>
          </button>
        </div>

        <div className="am-divider" aria-hidden="true" />

        <button type="button" role="menuitem" data-menu-item className="am-logout am-reveal" onClick={onLogout}>
          <MenuIcon name="logout" />
          <span>{t("menu.logout")}</span>
        </button>
      </>
    );
  };

  const renderModel = () => {
    const models = overview?.models ?? [];
    const activeSource = overview?.model.effective_source;
    const activeBuiltin = overview?.model.builtin_model_id;
    const personalReady = Boolean(overview?.model.personal_configured);
    return (
      <>
        <div className="am-subhead">
          <button type="button" role="menuitem" data-menu-item data-subview-back="true" className="am-back" onClick={() => { setView("main"); focusViewTrigger("model"); }} aria-label={t("common.back")}>
            <Chevron dir="left" />
          </button>
          <span className="am-subtitle">{t("menu.model_title")}</span>
          <span className="am-subhead-spacer" aria-hidden="true" />
        </div>

        <div className="am-section-head am-reveal">
          <span className="am-section-label">{t("menu.model_builtin")}</span>
          <span className="am-rule-chip">{t("menu.model_points_rule")}</span>
        </div>
        {models.length ? (
          <div className="am-group am-reveal">
            {models.map((item) => {
              const selected = activeSource === "builtin" && activeBuiltin === item.id && !item.locked;
              const busy = modelBusy === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-menu-item
                  disabled={Boolean(modelBusy)}
                  className={`am-model-row ${selected ? "selected" : ""} ${item.locked ? "locked" : ""}`}
                  onClick={() => void handleBuiltin(item.id, item.locked)}
                >
                  <span className={`am-radio am-radio--model ${selected ? "checked" : ""}`} aria-hidden="true">
                    {selected ? <MenuIcon name="check" /> : item.locked ? <MenuIcon name="lock" /> : <i />}
                  </span>
                  <span className="am-model-info">
                    <span className="am-model-name">{item.display_name}</span>
                    <span className="am-model-id" title={`${item.model_id} · ${t("menu.model_points_rate", { rate: formatPointsMultiplier(item.points_per_1k) })}`}>
                      {t("menu.model_points_rate", { rate: formatPointsMultiplier(item.points_per_1k) })}
                    </span>
                  </span>
                  <span className="am-model-right">
                    {item.locked ? (
                      <span className="am-lock-tag">{t("menu.model_locked_tier", { tier: t(`tier.${item.min_tier}`) })}</span>
                    ) : busy ? (
                      <span className="am-model-state">…</span>
                    ) : selected ? (
                      <span className="am-model-state">{t("menu.model_current")}</span>
                    ) : (
                      <span className="am-tier am-tier--sm am-tier--plain">{t(`tier.${item.min_tier}`)}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="am-empty am-reveal">
            <MenuIcon name="model" />
            <p>{t("menu.model_no_builtin")}</p>
          </div>
        )}

        <div className="am-section-head am-reveal">
          <span className="am-section-label">{t("menu.model_personal")}</span>
        </div>
        <div className="am-group am-reveal">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={activeSource === "personal"}
            data-menu-item
            disabled={Boolean(modelBusy)}
            className={`am-model-row ${activeSource === "personal" ? "selected" : ""}`}
            onClick={() => void handlePersonal()}
          >
            <span className={`am-radio am-radio--model ${activeSource === "personal" ? "checked" : ""}`} aria-hidden="true">
              {activeSource === "personal" ? <MenuIcon name="check" /> : <i />}
            </span>
            <span className="am-model-info">
              <span className="am-model-name">{t("menu.model_personal")}</span>
              <span className="am-model-id">
                {personalReady
                  ? overview?.model.personal_model || t("menu.model_personal_badge")
                  : t("menu.model_personal_unconfigured")}
              </span>
            </span>
            <span className="am-model-right">
              {modelBusy === "personal" ? (
                <span className="am-model-state">…</span>
              ) : !personalReady ? (
                <span className="am-action-chip">{t("menu.model_configure_personal")}</span>
              ) : activeSource === "personal" ? (
                <span className="am-model-state">{t("menu.model_current")}</span>
              ) : null}
            </span>
          </button>
        </div>

        <p className="am-hint am-reveal">
          {t("menu.model_balance_hint", { balance })}
        </p>
      </>
    );
  };

  return (
    <>
    <div
      ref={rootRef}
      id="account-menu"
      className={`account-menu-v2 account-menu-v2--${variant}`}
      role="menu"
      aria-label={user ? t("menu.account") : t("menu.guest_title")}
      onKeyDown={handleMenuKeyDown}
    >
      {showPetSlot ? <div ref={petSlotRef} className="am-pet-slot" aria-hidden="true" /> : null}
      {view === "main" ? renderMain() : null}
      {view === "model" ? renderModel() : null}
    </div>
    {flyout
      ? createPortal(
          <div
            ref={flyoutRef}
            className="am-flyout"
            role="menu"
            aria-label={flyout.kind === "language" ? t("menu.language") : t("menu.theme")}
            style={{ left: flyout.x, top: flyout.y }}
            onMouseEnter={cancelFlyoutClose}
            onMouseLeave={scheduleFlyoutClose}
          >
            {flyout.kind === "language" ? (
              <>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={prefs.language === "zh"}
                  className={`am-flyout-option ${prefs.language === "zh" ? "selected" : ""}`}
                  onClick={() => {
                    setLanguage("zh");
                    setFlyout(null);
                  }}
                >
                  <span>简体中文</span>
                  <span className="am-flyout-check" aria-hidden="true">
                    {prefs.language === "zh" ? <MenuIcon name="check" /> : null}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={prefs.language === "en"}
                  className={`am-flyout-option ${prefs.language === "en" ? "selected" : ""}`}
                  onClick={() => {
                    setLanguage("en");
                    setFlyout(null);
                  }}
                >
                  <span>English</span>
                  <span className="am-flyout-check" aria-hidden="true">
                    {prefs.language === "en" ? <MenuIcon name="check" /> : null}
                  </span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={prefs.theme === "dark"}
                  className={`am-flyout-option ${prefs.theme === "dark" ? "selected" : ""}`}
                  onClick={() => {
                    setThemePreference("dark");
                    setFlyout(null);
                  }}
                >
                  <span className="am-flyout-option-main">
                    <MenuIcon name="moon" />
                    <span>{t("menu.theme_dark")}</span>
                  </span>
                  <span className="am-flyout-check" aria-hidden="true">
                    {prefs.theme === "dark" ? <MenuIcon name="check" /> : null}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={prefs.theme === "light"}
                  className={`am-flyout-option ${prefs.theme === "light" ? "selected" : ""}`}
                  onClick={() => {
                    setThemePreference("light");
                    setFlyout(null);
                  }}
                >
                  <span className="am-flyout-option-main">
                    <MenuIcon name="sun" />
                    <span>{t("menu.theme_light")}</span>
                  </span>
                  <span className="am-flyout-check" aria-hidden="true">
                    {prefs.theme === "light" ? <MenuIcon name="check" /> : null}
                  </span>
                </button>
              </>
            )}
          </div>,
          document.body,
        )
      : null}
    </>
  );
}
