import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "../../api/client";
import { useAccount } from "../../lib/account";
import { shortId } from "../../lib/format";

const TERMINAL_PROMPT = "agent@sandbox:~$";

interface TerminalDrawerProps {
  open: boolean;
  scanId: string | null;
  onClose: () => void;
  toolLabels: Record<string, string>;
}

export function TerminalDrawer({ open, scanId, onClose, toolLabels }: TerminalDrawerProps) {
  const { t } = useAccount();
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const query = useQuery({
    queryKey: ["scan", scanId ?? "none"],
    queryFn: () => api.scans.get(scanId as string),
    enabled: open && Boolean(scanId),
    refetchInterval: (observer) => {
      const data = observer.state.data as { status?: string } | undefined;
      return data && (data.status === "running" || data.status === "queued") ? 2500 : false;
    },
    refetchIntervalInBackground: false,
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const frame = window.requestAnimationFrame(() => closeRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  const scan = query.data;
  const steps = scan?.steps ?? [];
  const forbidden = query.error instanceof ApiError && (query.error.status === 403 || query.error.status === 404);

  return createPortal(
    <div
      className="aw-terminal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="aw-terminal-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t("agent.terminal.title")}
      >
        <header className="aw-terminal-head">
          <div className="aw-terminal-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="aw-terminal-title">
            <strong>{t("agent.terminal.title")}</strong>
            <span>
              {scanId
                ? `${shortId(scanId)} · ${scan?.status ?? t("common.loading")}`
                : t("agent.terminal.waiting")}
            </span>
          </div>
          <button
            type="button"
            ref={closeRef}
            className="aw-terminal-close"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l14 14M19 5 5 19" />
            </svg>
          </button>
        </header>

        <div className="aw-terminal-body">
          {!scanId ? (
            <div className="aw-term-note">{t("agent.terminal.empty")}</div>
          ) : query.isLoading ? (
            <div className="aw-term-note">{t("agent.terminal.loading")}</div>
          ) : query.isError ? (
            <div className="aw-term-note aw-term-note--error">
              <span>{forbidden ? t("agent.terminal.forbidden") : t("agent.terminal.load_failed")}</span>
              {!forbidden ? (
                <button type="button" className="aw-inline-btn" onClick={() => void query.refetch()}>
                  {t("common.retry")}
                </button>
              ) : null}
            </div>
          ) : !steps.length ? (
            <div className="aw-term-note">{t("agent.terminal.empty")}</div>
          ) : (
            <>
              <div className="aw-term-meta aw-term-overview">
                <span>{scan?.target_url || shortId(scanId)}</span>
                <span>mode {scan?.mode ?? "-"}</span>
                <span>status {scan?.status ?? "-"}</span>
              </div>
              {steps.map((step) => (
                <div key={step.id} className="aw-term-step">
                  <div className="aw-term-line aw-term-cmd">
                    <span className="aw-term-prompt">{TERMINAL_PROMPT}</span>
                    <span>{step.command || `builtin:${step.tool}`}</span>
                  </div>
                  {step.output ? (
                    <pre className="aw-term-out">{step.output.split("\n").slice(-40).join("\n")}</pre>
                  ) : null}
                  {!step.output && step.stderr ? (
                    <pre className="aw-term-out aw-term-err">{step.stderr.split("\n").slice(-40).join("\n")}</pre>
                  ) : null}
                  <div className="aw-term-line aw-term-meta">
                    <span className={step.exit_code === 0 ? "aw-term-ok" : "aw-term-bad"}>
                      {step.exit_code === 0 ? "✓" : "✕"} exit {step.exit_code ?? "-"}
                    </span>
                    <span>{step.duration_ms}ms</span>
                    <span>{toolLabels[step.tool] || step.tool}</span>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
