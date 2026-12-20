import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { useAccount } from "../../lib/account";

type HeaderPanel = "header-more";

interface AgentHeaderProps {
  envState: "checking" | "ready" | "busy" | "fallback";
  envText: string;
  running: boolean;
  openPanel: string | null;
  onOpenPanel: (panel: HeaderPanel) => void;
  onClosePanel: (panel: HeaderPanel) => void;
  onNewSession: () => void;
  terminalEnabled: boolean;
  onOpenTerminal: (trigger?: HTMLElement | null) => void;
}

function TasksIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 6h14M5 12h14M5 18h9" />
    </svg>
  );
}

function TerminalIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <path d="m8 10 2.5 2L8 14M13 14h3" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <circle cx="6" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="18" cy="12" r="1.5" />
    </svg>
  );
}

export function AgentHeader({
  envState,
  envText,
  running,
  openPanel,
  onOpenPanel,
  onClosePanel,
  onNewSession,
  terminalEnabled,
  onOpenTerminal,
}: AgentHeaderProps) {
  const { t } = useAccount();
  const headerRef = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const moreOpen = openPanel === "header-more";

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!headerRef.current?.contains(event.target as Node)) {
        onClosePanel("header-more");
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClosePanel("header-more");
      window.requestAnimationFrame(() => {
        if (triggerRef.current && document.contains(triggerRef.current)) triggerRef.current.focus();
      });
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen, onClosePanel]);

  const terminalTitle = terminalEnabled ? undefined : t("agent.header.terminal_disabled");

  const moreMenu = moreOpen ? (
    <div className="aw-pop aw-more-pop" role="menu" aria-label={t("agent.header.actions")}>
      <Link className="aw-more-item" role="menuitem" to="/scans">
        <TasksIcon />
        <span>{t("agent.header.tasks")}</span>
      </Link>
      <button
        type="button"
        role="menuitem"
        className="aw-more-item"
        disabled={!terminalEnabled}
        title={terminalTitle}
        onClick={(event) => onOpenTerminal(event.currentTarget)}
      >
        <TerminalIcon />
        <span>{t("agent.header.terminal")}</span>
      </button>
    </div>
  ) : null;

  return (
    <header className="aw-header" ref={headerRef}>
      <div className="aw-header-left">
        <div className="aw-env" title={envText}>
          <i className={`aw-env-dot aw-env-dot--${envState}`} aria-hidden="true" />
          <span>{envText}</span>
        </div>
      </div>

      <div className="aw-header-actions">
        <Link className="aw-head-btn" to="/scans">
          <TasksIcon />
          <span>{t("agent.header.tasks")}</span>
        </Link>
        <button
          type="button"
          className={`aw-head-btn${terminalEnabled ? "" : " is-muted"}`}
          disabled={!terminalEnabled}
          title={terminalTitle}
          onClick={(event) => onOpenTerminal(event.currentTarget)}
        >
          <TerminalIcon />
          <span>{t("agent.header.terminal")}</span>
        </button>
        <button
          type="button"
          className="aw-new-btn"
          onClick={onNewSession}
          disabled={running}
          title={running ? t("agent.new_session_running_title") : undefined}
        >
          <PlusIcon />
          <span>{t("agent.new_session")}</span>
        </button>
      </div>

      <div className="aw-header-compact">
        <button
          type="button"
          className="aw-icon-btn aw-compact-new"
          onClick={onNewSession}
          disabled={running}
          title={running ? t("agent.new_session_running_title") : t("agent.new_session")}
          aria-label={t("agent.new_session")}
        >
          <PlusIcon />
        </button>
        <button
          type="button"
          className={`aw-icon-btn${moreOpen ? " is-open" : ""}`}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          aria-label={t("agent.header.actions")}
          onClick={(event) => {
            triggerRef.current = event.currentTarget;
            onOpenPanel("header-more");
          }}
        >
          <MoreIcon />
        </button>
      </div>

      {moreMenu}
    </header>
  );
}
