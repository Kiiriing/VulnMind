import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ScanDetail } from "../../api/types";
import { useAccount } from "../../lib/account";
import {
  buildTurns,
  countTurnRecords,
  isTurnCollapsible,
  type RenderTurn,
} from "../../lib/agent/model";
import type { Message, PendingAuth } from "../../lib/agent/session";
import type { UiBag } from "../../lib/agent/ui";
import { AgentTurn } from "./AgentTurn";

const HISTORY_COLLAPSE_THRESHOLD = 8;
const HISTORY_KEEP_TURNS = 4;
const FOLLOW_THRESHOLD = 64;

interface AgentThreadProps {
  messages: Message[];
  sessionId: string;
  activeScanId: string | null;
  activeDetail: ScanDetail | undefined;
  activeLoading: boolean;
  activeError: unknown;
  running: boolean;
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
  focusChangeTurnId: string | null;
  focusChangeSignal: number;
}

function ChevronDown({ open }: { open: boolean }) {
  return (
    <svg
      className={`aw-chevron aw-chevron--down${open ? " is-open" : ""}`}
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function ArrowDownIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14M6 13l6 6 6-6" />
    </svg>
  );
}

export function AgentThread({
  messages,
  sessionId,
  activeScanId,
  activeDetail,
  activeLoading,
  activeError,
  running,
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
  focusChangeTurnId,
  focusChangeSignal,
}: AgentThreadProps) {
  const { t, language, prefs } = useAccount();
  const queryClient = useQueryClient();
  const threadRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const historyKey = `${sessionId}:history-expanded`;
  const [historyExpanded, setHistoryExpanded] = useState(() => ui.get<boolean>(historyKey, false));

  const turns = useMemo(() => buildTurns(messages), [messages]);

  const collapseCount = useMemo(() => {
    if (turns.length <= HISTORY_COLLAPSE_THRESHOLD) return 0;
    let prefix = 0;
    for (const turn of turns) {
      if (!isTurnCollapsible(turn, activeScanId, running)) break;
      prefix += 1;
    }
    return Math.max(0, Math.min(prefix, turns.length - HISTORY_KEEP_TURNS));
  }, [turns, activeScanId, running]);

  const hiddenTurns = collapseCount > 0 ? turns.slice(0, collapseCount) : [];
  const visibleTurns =
    collapseCount > 0 && !historyExpanded ? turns.slice(collapseCount) : turns;

  const hiddenCounts = useMemo(() => {
    if (!hiddenTurns.length) return { messages: 0, activities: 0 };
    return countTurnRecords(hiddenTurns, (scanId) =>
      queryClient.getQueryData<ScanDetail>(["scan", scanId]),
    );
  }, [hiddenTurns, queryClient]);

  const contentSignature = `${messages.length}:${messages[messages.length - 1]?.text.length ?? 0}:${activeDetail?.status ?? ""}:${activeDetail?.steps?.length ?? 0}:${activeDetail?.progress ?? 0}`;

  useLayoutEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [sessionId]);

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    if (atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    } else {
      setShowJump(true);
    }
    // 仅在内容变化时决定是否跟随或提示回到底部
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentSignature]);

  const onScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distance <= FOLLOW_THRESHOLD;
    atBottomRef.current = atBottom;
    if (atBottom) setShowJump(false);
  };

  const scrollToLatest = () => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: prefs.reduce_motion ? "auto" : "smooth" });
    atBottomRef.current = true;
    setShowJump(false);
  };

  const toggleHistory = () => {
    setHistoryExpanded((current) => {
      const next = !current;
      ui.set(historyKey, next);
      return next;
    });
  };

  const collapseLabel = (() => {
    if (hiddenCounts.activities > 0) {
      const messagesCount = hiddenCounts.messages;
      const activitiesCount = hiddenCounts.activities;
      if (language === "en" && messagesCount === 1 && activitiesCount === 1) {
        return t("agent.history.collapsed_both_one", { messages: messagesCount, activities: activitiesCount });
      }
      return t("agent.history.collapsed", { messages: messagesCount, activities: activitiesCount });
    }
    if (language === "en" && hiddenCounts.messages === 1) {
      return t("agent.history.collapsed_messages_one", { messages: hiddenCounts.messages });
    }
    return t("agent.history.collapsed_messages", { messages: hiddenCounts.messages });
  })();

  const renderTurn = (turn: RenderTurn, index: number, list: RenderTurn[]) => (
    <AgentTurn
      key={turn.id}
      turn={turn}
      activeScanId={activeScanId}
      activeDetail={activeDetail}
      activeLoading={activeLoading}
      activeError={activeError}
      toolLabels={toolLabels}
      pendingAuth={pendingAuth}
      authChecked={authChecked}
      creating={creating}
      onAuthCheck={onAuthCheck}
      onStartAuthorized={onStartAuthorized}
      onCancelAuth={onCancelAuth}
      onOpenTerminal={onOpenTerminal}
      canRestoreDraft={Boolean(canRestoreDraft) && index === list.length - 1}
      onRestoreDraft={onRestoreDraft}
      ui={ui}
      turnUiKey={`${sessionId}:${turn.id}`}
      focusChangeSignal={focusChangeTurnId === turn.id ? focusChangeSignal : 0}
    />
  );

  return (
    <div className="aw-thread-wrap">
      <div className="aw-thread" ref={threadRef} onScroll={onScroll}>
        <div className="aw-thread-inner">
          {collapseCount > 0 ? (
            <div className="aw-history-collapse">
              {historyExpanded ? (
                <>
                  <button
                    type="button"
                    className="aw-history-collapsed-btn"
                    aria-expanded="true"
                    onClick={toggleHistory}
                  >
                    <ChevronDown open />
                    <span>{t("agent.history.collapse")}</span>
                  </button>
                  {hiddenTurns.map((turn, index) => renderTurn(turn, index, turns))}
                </>
              ) : (
                <button
                  type="button"
                  className="aw-history-collapsed-btn"
                  aria-expanded="false"
                  aria-label={t("agent.history.expand")}
                  onClick={toggleHistory}
                >
                  <ChevronDown open={false} />
                  <span>{collapseLabel}</span>
                </button>
              )}
            </div>
          ) : null}

          {visibleTurns.map((turn, index) => renderTurn(turn, index, visibleTurns))}
        </div>
      </div>

      {showJump ? (
        <button type="button" className="aw-jump-btn" onClick={scrollToLatest}>
          <ArrowDownIcon />
          <span>{t("agent.activity.latest")}</span>
        </button>
      ) : null}
    </div>
  );
}
