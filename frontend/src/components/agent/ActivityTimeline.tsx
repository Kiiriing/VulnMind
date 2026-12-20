import { useEffect, useMemo, useState } from "react";
import type { ScanDetail } from "../../api/types";
import { useAccount } from "../../lib/account";
import {
  buildToolStats,
  dedupeEvents,
  dedupeSteps,
  formatSeconds,
  formatStageSeconds,
  parseTime,
  scanDurationSeconds,
  type ToolRow,
  type ToolStats,
} from "../../lib/agent/model";

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`aw-chevron${open ? " is-open" : ""}`}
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
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5 9.5 17 19 7.5" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2.5" />
    </svg>
  );
}

function TerminalGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <path d="m8 10 2.5 2L8 14M13 14h3" />
    </svg>
  );
}

function ToolSummary({
  stats,
  onOpenTerminal,
}: {
  stats: ToolStats;
  onOpenTerminal: () => void;
}) {
  const { t, language } = useAccount();

  const statusLabel = (row: ToolRow) => {
    if (row.status === "running") return t("agent.tool.status.running");
    if (row.status === "failed")
      return row.failedCount > 0
        ? t("agent.tool.status.failed_count", { count: row.failedCount })
        : t("agent.tool.status.failed");
    if (row.status === "unknown") return t("agent.tool.status.unknown");
    return t("agent.tool.status.done");
  };

  return (
    <div className="aw-tools">
      <div className="aw-tools-head">
        <span className="aw-tools-title">
          {t(language === "en" && stats.toolCount === 1 ? "agent.activity.tool_count_one" : "agent.activity.tool_count", {
            count: stats.toolCount,
          })}
          <span className="aw-dot">·</span>
          {t(language === "en" && stats.callCount === 1 ? "agent.activity.call_count_one" : "agent.activity.call_count", {
            count: stats.callCount,
          })}
          {stats.commandCount > 0 ? (
            <>
              <span className="aw-dot">·</span>
              {t(
                language === "en" && stats.commandCount === 1
                  ? "agent.activity.recorded_commands_one"
                  : "agent.activity.recorded_commands",
                { count: stats.commandCount },
              )}
            </>
          ) : null}
        </span>
      </div>
      <div className="aw-tool-table" role="table" aria-label={t("agent.activity.tools_aria")}>
        <div className="aw-tool-row aw-tool-row--head" role="row">
          <span role="columnheader">{t("agent.tools.name")}</span>
          <span role="columnheader" className="aw-tool-calls">
            {t("agent.tools.calls")}
          </span>
          <span role="columnheader">{t("agent.tools.status")}</span>
        </div>
        {stats.rows.map((row) => (
          <div className="aw-tool-row" role="row" key={row.tool}>
            <span className="aw-tool-name" role="cell" title={row.tool}>
              <i aria-hidden="true" />
              {row.label}
            </span>
            <span className="aw-tool-calls" role="cell">
              {row.calls}
            </span>
            <span className={`aw-tool-status aw-tool-status--${row.status}`} role="cell">
              <i aria-hidden="true" />
              {statusLabel(row)}
            </span>
          </div>
        ))}
      </div>
      <button type="button" className="aw-tools-foot" onClick={onOpenTerminal}>
        <TerminalGlyph />
        <span>{t("agent.activity.terminal")}</span>
      </button>
    </div>
  );
}

interface StageItem {
  id: string;
  title: string;
  at: number | null;
  duration: number | null;
  steps: { id: string; label: string; status: string; duration: number }[];
}

interface ActivityTimelineProps {
  scanId: string;
  scan: ScanDetail | undefined;
  loading: boolean;
  error: unknown;
  variant: "active" | "terminal";
  fallbackStatus?: "completed" | "failed" | "cancelled";
  toolLabels: Record<string, string>;
  onOpenTerminal: (scanId: string) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  stageState: { current: string | null; expanded: Record<string, boolean> };
  onStageStateChange: (next: { current: string | null; expanded: Record<string, boolean> }) => void;
}

export function ActivityTimeline({
  scanId,
  scan,
  loading,
  error,
  variant,
  fallbackStatus,
  toolLabels,
  onOpenTerminal,
  expanded,
  onToggleExpanded,
  stageState,
  onStageStateChange,
}: ActivityTimelineProps) {
  const { t, language, prefs } = useAccount();
  const reduceMotion = prefs.reduce_motion;
  const running = scan ? scan.status === "running" || scan.status === "queued" : variant === "active";
  const now = useNow(running && variant === "active");

  const steps = useMemo(() => dedupeSteps(scan?.steps), [scan?.steps]);
  const phaseEvents = useMemo(
    () => dedupeEvents(scan?.events).filter((event) => event.kind === "phase"),
    [scan?.events],
  );
  const stats = useMemo(() => buildToolStats(scan?.steps, toolLabels), [scan?.steps, toolLabels]);
  const duration = scanDurationSeconds(scan, now);

  const stages: StageItem[] = useMemo(() => {
    const items: StageItem[] = [];
    const phaseTimes = phaseEvents.map((event) => parseTime(event.created_at));
    const fallbackEnd = running ? now : (parseTime(scan?.finished_at) ?? atOrNull(scan?.finished_at));
    for (let index = 0; index < phaseEvents.length; index += 1) {
      const event = phaseEvents[index];
      const start = phaseTimes[index];
      const nextStart = phaseTimes[index + 1] ?? fallbackEnd;
      let stageDuration: number | null = null;
      if (start !== null && nextStart !== null && nextStart >= start) {
        stageDuration = (nextStart - start) / 1000;
      }
      const endTime = phaseTimes[index + 1] ?? fallbackEnd;
      const related = steps.filter((step) => {
        const stamp = parseTime(step.created_at);
        if (stamp === null || start === null) return false;
        return stamp >= start && (endTime === null || stamp <= endTime);
      });
      items.push({
        id: event.id,
        title: event.message,
        at: start,
        duration: stageDuration,
        steps: related.map((step) => ({
          id: step.id,
          label: toolLabels[step.tool] || step.tool || "—",
          status: step.status,
          duration: step.duration_ms,
        })),
      });
    }
    return items;
  }, [phaseEvents, steps, running, now, scan?.finished_at, toolLabels]);

  const currentStageTitle =
    scan?.status === "queued"
      ? t("agent.activity.queued")
      : scan?.stage || t("agent.activity.running");

  const lastPhaseTime = phaseEvents.length
    ? parseTime(phaseEvents[phaseEvents.length - 1].created_at)
    : null;
  const currentSteps = useMemo(() => {
    const list = steps.filter((step) => {
      const stamp = parseTime(step.created_at);
      if (lastPhaseTime !== null && stamp !== null) return stamp >= lastPhaseTime;
      return lastPhaseTime === null;
    });
    return list.slice(-2);
  }, [steps, lastPhaseTime]);

  const toggleStage = (id: string) => {
    onStageStateChange({
      ...stageState,
      expanded: { ...stageState.expanded, [id]: !stageState.expanded[id] },
    });
  };

  const toggleCurrentStage = () => {
    const isCollapsed = stageState.current === currentStageTitle;
    onStageStateChange({ ...stageState, current: isCollapsed ? null : currentStageTitle });
  };

  const renderStages = (allowCurrent: boolean) => (
    <ol className="aw-stages">
      {stages.map((stage) => {
        const open = Boolean(stageState.expanded[stage.id]);
        return (
          <li key={stage.id} className="aw-stage">
            <button
              type="button"
              className="aw-stage-head"
              aria-expanded={open}
              onClick={() => toggleStage(stage.id)}
            >
              <span className="aw-stage-icon aw-stage-icon--done" aria-hidden="true">
                <CheckIcon />
              </span>
              <span className="aw-stage-title">{stage.title}</span>
              {stage.duration !== null ? (
                <span className="aw-stage-duration">{formatStageSeconds(stage.duration, language)}</span>
              ) : null}
              <Chevron open={open} />
            </button>
            {open ? (
              <div className="aw-stage-body">
                {stage.steps.length ? (
                  <ul className="aw-stage-steps">
                    {stage.steps.map((step) => (
                      <li key={step.id} className={`aw-stage-step aw-stage-step--${step.status}`}>
                        <i aria-hidden="true" />
                        <span>{step.label}</span>
                        {step.duration > 0 ? <em>{formatStageSeconds(step.duration / 1000, language)}</em> : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="aw-stage-empty">{t("agent.activity.no_records")}</p>
                )}
              </div>
            ) : null}
          </li>
        );
      })}

      {allowCurrent && scan ? (
        <li className="aw-stage aw-stage--current">
          <button
            type="button"
            className="aw-stage-head"
            aria-expanded={stageState.current !== currentStageTitle}
            onClick={toggleCurrentStage}
          >
            <span className={`aw-stage-icon aw-stage-icon--live${reduceMotion ? " is-static" : ""}`} aria-hidden="true">
              {scan.status === "queued" ? <i className="aw-stage-dot" /> : <span className="aw-spinner aw-spinner--sm" />}
            </span>
            <span className="aw-stage-title">{currentStageTitle}</span>
            <Chevron open={stageState.current !== currentStageTitle} />
          </button>
          {stageState.current !== currentStageTitle ? (
            <div className="aw-stage-body">
              {currentSteps.length ? (
                <ul className="aw-stage-steps">
                  {currentSteps.map((step) => (
                    <li key={step.id} className={`aw-stage-step aw-stage-step--${step.status}`}>
                      <i aria-hidden="true" />
                      <span>
                        {t("agent.activity.current_step", { tool: toolLabels[step.tool] || step.tool || "—" })}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </li>
      ) : null}
    </ol>
  );

  if (variant === "active") {
    const queued = scan?.status === "queued";
    return (
      <section className="aw-activity aw-activity--active" aria-label={t("agent.activity.running")}>
        <div className="aw-activity-running">
          <span className={`aw-spinner${reduceMotion ? " is-static" : ""}`} aria-hidden="true" />
          <strong>{t("agent.thinking")}</strong>
          {duration !== null && !queued ? (
            <span className="aw-activity-elapsed">· {formatSeconds(duration, language)}</span>
          ) : null}
        </div>
        {error ? (
          <div className="aw-activity-error">{t("agent.activity.sync_pending")}</div>
        ) : (
          <>
            {renderStages(true)}
            {stats.rows.length ? (
              <ToolSummary stats={stats} onOpenTerminal={() => onOpenTerminal(scanId)} />
            ) : null}
          </>
        )}
      </section>
    );
  }

  const status = scan?.status ?? fallbackStatus ?? "unknown";
  const statusLabel =
    status === "unknown"
      ? t("agent.activity.sync_pending")
      : status === "failed"
        ? t("agent.activity.failed")
        : status === "cancelled"
          ? t("agent.activity.cancelled")
          : t("agent.activity.done");

  const segments: string[] = [];
  if (stats.toolCount > 0) {
    segments.push(
      t(language === "en" && stats.toolCount === 1 ? "agent.activity.tool_count_one" : "agent.activity.tool_count", {
        count: stats.toolCount,
      }),
    );
  }
  if (stats.commandCount > 0) {
    segments.push(
      t(
        language === "en" && stats.commandCount === 1
          ? "agent.activity.command_count_one"
          : "agent.activity.command_count",
        { count: stats.commandCount },
      ),
    );
  }
  if (duration !== null) segments.push(formatSeconds(duration, language));
  const unfinished = stats.rows.reduce((sum, row) => sum + row.failedCount, 0);
  if (unfinished > 0) {
    segments.push(t("agent.activity.unfinished_count", { count: unfinished }));
  }

  return (
    <section className={`aw-activity aw-activity--terminal aw-activity--${status}`}>
      <button
        type="button"
        className="aw-activity-summary"
        aria-expanded={expanded}
        onClick={onToggleExpanded}
      >
        <span className={`aw-activity-status-icon aw-activity-status-icon--${status}`} aria-hidden="true">
          {status === "completed" ? <CheckIcon /> : status === "failed" ? <CrossIcon /> : <StopIcon />}
        </span>
        <span className="aw-activity-summary-label">{statusLabel}</span>
        {segments.map((segment) => (
          <span key={segment} className="aw-activity-seg">
            <span className="aw-dot">·</span>
            {segment}
          </span>
        ))}
        <Chevron open={expanded} />
      </button>
      {expanded ? (
        <div className="aw-activity-expanded">
          {loading && !scan ? (
            <div className="aw-activity-note">{t("common.loading")}</div>
          ) : error && !scan ? (
            <div className="aw-activity-error">{t("agent.activity.load_failed")}</div>
          ) : (
            <>
              {stages.length ? renderStages(false) : null}
              {!stages.length && steps.length ? (
                <ul className="aw-stage-steps aw-stage-steps--terminal">
                  {steps.map((step) => (
                    <li key={step.id} className={`aw-stage-step aw-stage-step--${step.status}`}>
                      <i aria-hidden="true" />
                      <span>{toolLabels[step.tool] || step.tool || "—"}</span>
                      {step.duration_ms > 0 ? (
                        <em>{formatStageSeconds(step.duration_ms / 1000, language)}</em>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {stats.rows.length ? (
                <ToolSummary stats={stats} onOpenTerminal={() => onOpenTerminal(scanId)} />
              ) : null}
              {!stages.length && !steps.length ? (
                <div className="aw-activity-note">{t("agent.activity.no_records")}</div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

function atOrNull(value: string | null | undefined): number | null {
  return parseTime(value);
}
