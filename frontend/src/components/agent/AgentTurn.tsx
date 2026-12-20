import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { ScanDetail } from "../../api/types";
import { useAccount } from "../../lib/account";
import { terminalMessage, type RenderTurn } from "../../lib/agent/model";
import { isCancelledMessage, type Message, type PendingAuth } from "../../lib/agent/session";
import type { UiBag } from "../../lib/agent/ui";
import { Markdown } from "../Markdown";
import { ActivityTimeline } from "./ActivityTimeline";
import { ReplyBody } from "./ReplyBody";

interface StageState {
  current: string | null;
  expanded: Record<string, boolean>;
}

interface AgentTurnProps {
  turn: RenderTurn;
  activeScanId: string | null;
  activeDetail: ScanDetail | undefined;
  activeLoading: boolean;
  activeError: unknown;
  toolLabels: Record<string, string>;
  pendingAuth: PendingAuth | null;
  authChecked: boolean;
  creating: boolean;
  onAuthCheck: (checked: boolean) => void;
  onStartAuthorized: () => void;
  onCancelAuth: (msgId: string) => void;
  onOpenTerminal: (scanId: string) => void;
  canRestoreDraft: boolean;
  onRestoreDraft: () => void;
  ui: UiBag;
  turnUiKey: string;
  focusChangeSignal: number;
}

function ShieldIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l8 4v6c0 4.5-3.4 7.7-8 8-4.6-.3-8-3.5-8-8V7z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  );
}

function AuthCard({
  message,
  isCurrent,
  authChecked,
  creating,
  onAuthCheck,
  onStartAuthorized,
  onCancelAuth,
}: {
  message: Message;
  isCurrent: boolean;
  authChecked: boolean;
  creating: boolean;
  onAuthCheck: (checked: boolean) => void;
  onStartAuthorized: () => void;
  onCancelAuth: (msgId: string) => void;
}) {
  const { t } = useAccount();
  const checked = isCurrent && authChecked;
  return (
    <div className="aw-auth-card">
      <div className="aw-auth-title">
        <ShieldIcon />
        <span>{t("agent.auth.need")}</span>
      </div>
      <label className="aw-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={!isCurrent || creating}
          onChange={(event) => onAuthCheck(event.target.checked)}
        />
        <span>{t("agent.auth.confirm")}</span>
      </label>
      <div className="aw-auth-actions">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={creating || !checked}
          onClick={onStartAuthorized}
        >
          {creating ? <span className="spinner dark" /> : null}
          {t("agent.auth.start")}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={creating}
          onClick={() => onCancelAuth(message.id)}
        >
          {t("agent.auth.cancel")}
        </button>
      </div>
    </div>
  );
}

export function AgentTurn({
  turn,
  activeScanId,
  activeDetail,
  activeLoading,
  activeError,
  toolLabels,
  pendingAuth,
  authChecked,
  creating,
  onAuthCheck,
  onStartAuthorized,
  onCancelAuth,
  onOpenTerminal,
  canRestoreDraft,
  onRestoreDraft,
  ui,
  turnUiKey,
  focusChangeSignal,
}: AgentTurnProps) {
  const { t } = useAccount();
  const scanId = turn.scanId;
  const terminal = terminalMessage(turn);
  const variant: "active" | "terminal" = terminal ? "terminal" : "active";
  const uiKey = turnUiKey;
  const activityKey = `${uiKey}:activity`;

  const [activityExpanded, setActivityExpanded] = useState(() => ui.get<boolean>(activityKey, false));
  const stageKey = `${uiKey}:stages`;
  const [stageState, setStageState] = useState<StageState>(() =>
    ui.get<StageState>(stageKey, { current: null, expanded: {} }),
  );

  const isActiveScan = Boolean(scanId && scanId === activeScanId);
  const shouldFetchHistory = Boolean(scanId && !isActiveScan && (variant === "active" || activityExpanded));
  const historyQuery = useQuery({
    queryKey: ["scan", scanId ?? "none"],
    queryFn: () => api.scans.get(scanId as string),
    enabled: shouldFetchHistory,
    staleTime: 60_000,
    refetchInterval: false,
  });

  const scan = isActiveScan ? activeDetail : historyQuery.data;
  const loading = isActiveScan ? activeLoading : historyQuery.isLoading;
  const error = isActiveScan ? activeError : historyQuery.error;

  const toggleActivity = () => {
    setActivityExpanded((current) => {
      const next = !current;
      ui.set(activityKey, next);
      return next;
    });
  };

  const updateStageState = (next: StageState) => {
    ui.set(stageKey, next);
    setStageState(next);
  };

  const terminalStatus: "completed" | "failed" | "cancelled" | undefined = terminal
    ? terminal.kind === "done"
      ? "completed"
      : terminal.kind === "error"
        ? "failed"
        : "cancelled"
    : undefined;

  const isCancelled = Boolean(terminal && (terminal.kind === "cancelled" || isCancelledMessage(terminal)));

  const nonTerminalMessages = terminal
    ? []
    : turn.assistants.filter((message) => message !== terminal);

  return (
    <article className="aw-turn">
      {turn.user ? (
        <div className="aw-user-row">
          <div className="aw-user-bubble">{turn.user.text}</div>
        </div>
      ) : null}

      {turn.assistants.length ? (
        <div className="aw-assistant">
          <div className="aw-assistant-head">
            <span className="aw-avatar" aria-hidden="true">
              VH
            </span>
            <span className="aw-assistant-name">VulnHunter AI</span>
          </div>

          {nonTerminalMessages.map((message) => {
            const isCurrentAuth = message.kind === "auth" && pendingAuth?.msgId === message.id;
            return (
              <div key={message.id} className="aw-assistant-block">
                <div className={`aw-prose${message.kind === "error" ? " aw-prose--danger" : ""}`}>
                  <Markdown text={message.text} />
                </div>
                {isCurrentAuth ? (
                  <AuthCard
                    message={message}
                    isCurrent
                    authChecked={authChecked}
                    creating={creating}
                    onAuthCheck={onAuthCheck}
                    onStartAuthorized={onStartAuthorized}
                    onCancelAuth={onCancelAuth}
                  />
                ) : null}
              </div>
            );
          })}

          {scanId && variant === "active" ? (
            <ActivityTimeline
              scanId={scanId}
              scan={scan}
              loading={loading}
              error={error}
              variant="active"
              toolLabels={toolLabels}
              onOpenTerminal={onOpenTerminal}
              expanded
              onToggleExpanded={toggleActivity}
              stageState={stageState}
              onStageStateChange={updateStageState}
            />
          ) : null}

          {terminal && scanId ? (
            <div className="aw-terminal-block">
              <ActivityTimeline
                scanId={scanId}
                scan={scan}
                loading={loading}
                error={error}
                variant="terminal"
                fallbackStatus={terminalStatus}
                toolLabels={toolLabels}
                onOpenTerminal={onOpenTerminal}
                expanded={activityExpanded}
                onToggleExpanded={toggleActivity}
                stageState={stageState}
                onStageStateChange={updateStageState}
              />
              {terminal.kind === "done" ? (
                <ReplyBody
                  message={terminal}
                  scanId={scanId}
                  ui={ui}
                  uiKey={uiKey}
                  focusChangeSignal={focusChangeSignal}
                  onOpenTerminal={onOpenTerminal}
                />
              ) : terminal.kind === "error" ? (
                <div className="aw-msg-error" role="alert">
                  {terminal.text}
                </div>
              ) : isCancelled ? (
                <div className="aw-prose aw-prose--muted">
                  <Markdown text={terminal.text} />
                </div>
              ) : null}
            </div>
          ) : null}

          {terminal && !scanId ? (
            terminal.kind === "done" ? (
              <ReplyBody
                message={terminal}
                ui={ui}
                uiKey={uiKey}
                focusChangeSignal={focusChangeSignal}
                onOpenTerminal={onOpenTerminal}
              />
            ) : terminal.kind === "error" ? (
              <div className="aw-msg-error" role="alert">
                {terminal.text}
              </div>
            ) : (
              <div className="aw-prose aw-prose--muted">
                <Markdown text={terminal.text} />
              </div>
            )
          ) : null}

          {canRestoreDraft ? (
            <div className="aw-restore-row">
              <button type="button" className="aw-restore-btn" onClick={onRestoreDraft}>
                {t("agent.reply.restore")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
