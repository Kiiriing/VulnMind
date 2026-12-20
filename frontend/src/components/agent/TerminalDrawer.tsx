import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "../../api/client";
import type { ScanStep } from "../../api/types";
import { useAccount } from "../../lib/account";
import { shortId } from "../../lib/format";
import { normalizeStepState } from "../../lib/agent/model";

const TERMINAL_PROMPT = "agent@sandbox:~$ ";
const STREAM_LIMIT = 40;

interface TerminalDrawerProps {
  open: boolean;
  scanId: string | null;
  onClose: () => void;
  toolLabels: Record<string, string>;
}

async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function TerminalDrawer({ open, scanId, onClose, toolLabels }: TerminalDrawerProps) {
  const { t } = useAccount();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [expandedStreams, setExpandedStreams] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState("");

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

  useEffect(() => {
    if (!open) {
      setExpandedStreams({});
      setCopiedKey("");
    }
  }, [open, scanId]);

  if (!open) return null;

  const scan = query.data;
  const steps = scan?.steps ?? [];
  const forbidden = query.error instanceof ApiError && (query.error.status === 403 || query.error.status === 404);

  const stateLabel = (step: ScanStep) =>
    t(`agent.terminal.status.${normalizeStepState(step)}`);
  const exitText = (step: ScanStep) =>
    typeof step.exit_code === "number" && Number.isInteger(step.exit_code)
      ? String(step.exit_code)
      : t("agent.terminal.not_recorded");
  const durationText = (step: ScanStep) =>
    typeof step.duration_ms === "number" && Number.isFinite(step.duration_ms) && step.duration_ms >= 0
      ? `${step.duration_ms} ms`
      : t("agent.terminal.not_recorded");
  const toolLabel = (step: ScanStep) => toolLabels[step.tool] || step.tool || "—";
  const metaText = (step: ScanStep) =>
    [
      stateLabel(step),
      t("agent.terminal.exit_code", { code: exitText(step) }),
      t("agent.terminal.duration", { duration: durationText(step) }),
      toolLabel(step),
    ].join(" · ");
  const diagnosticLine = (step: ScanStep) =>
    `#${step.seq} · ${toolLabel(step)} · ${metaText(step)}`;

  const flashCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((current) => (current === key ? "" : current)), 2000);
  };

  const copyDiagnostic = async () => {
    const text = steps
      .map(
        (step) =>
          `步骤 ${step.seq} · ${toolLabel(step)} · ${stateLabel(step)} · ${t("agent.terminal.exit_code", {
            code: exitText(step),
          })} · ${t("agent.terminal.duration", { duration: durationText(step) })}`,
      )
      .join("\n");
    const ok = await copyPlainText(text);
    flashCopied(ok ? "all" : "failed");
  };

  const renderStream = (step: ScanStep, kind: "stdout" | "stderr", value: string) => {
    if (!value) return null;
    const key = `${step.id}:${kind}`;
    const expanded = Boolean(expandedStreams[key]);
    const lines = value.split("\n");
    const truncated = lines.length > STREAM_LIMIT;
    const shown = expanded || !truncated ? value : lines.slice(-STREAM_LIMIT).join("\n");
    const label = kind === "stdout" ? t("agent.terminal.stdout") : t("agent.terminal.stderr");
    return (
      <div className="aw-term-stream">
        <div className="aw-term-stream-head">
          <span>{label}</span>
          {truncated ? (
            <button
              type="button"
              className="aw-inline-btn"
              aria-expanded={expanded}
              onClick={() =>
                setExpandedStreams((current) => ({ ...current, [key]: !current[key] }))
              }
            >
              {expanded ? t("agent.terminal.collapse") : t("agent.terminal.show_all")}
            </button>
          ) : null}
        </div>
        {truncated ? (
          <div className="aw-term-trunc">
            {t("agent.terminal.truncated_notice", {
              shown: expanded ? lines.length : STREAM_LIMIT,
              total: lines.length,
            })}
          </div>
        ) : null}
        <pre className={`aw-term-out${kind === "stderr" ? " aw-term-err" : ""}`}>{shown}</pre>
      </div>
    );
  };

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
                <button
                  type="button"
                  className="aw-inline-btn aw-term-copy"
                  aria-label={t("agent.terminal.copy_diag_aria")}
                  onClick={() => void copyDiagnostic()}
                >
                  {copiedKey === "all"
                    ? t("agent.terminal.copy_done")
                    : copiedKey === "failed"
                      ? t("agent.terminal.copy_failed")
                      : t("agent.terminal.copy_diag")}
                </button>
              </div>
              {steps.map((step) => (
                <div key={step.id} className="aw-term-step">
                  <div className="aw-term-line aw-term-cmd">
                    <span className="aw-term-prompt">{TERMINAL_PROMPT}</span>
                    <span>{step.command || `builtin:${step.tool}`}</span>
                  </div>
                  {renderStream(step, "stdout", step.output)}
                  {renderStream(step, "stderr", step.stderr)}
                  {!step.output && !step.stderr ? (
                    <pre className="aw-term-out aw-term-out--empty">{t("agent.terminal.empty_output")}</pre>
                  ) : null}
                  <div className="aw-term-line aw-term-meta">
                    <span
                      className={`aw-term-meta-text aw-term-meta-text--${normalizeStepState(step)}`}
                      title={diagnosticLine(step)}
                    >
                      {metaText(step)}
                    </span>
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
