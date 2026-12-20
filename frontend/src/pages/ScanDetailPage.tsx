import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { api, downloadWithAuth, streamScan } from "../api/client";
import type { ScanEvent, ScanStep } from "../api/types";
import { Collapse } from "../components/Collapse";
import { Markdown } from "../components/Markdown";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { SeverityChip, ScanStatusChip } from "../components/ui";
import { useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { findingStatusLabel, formatDateTime, formatDuration, shortId, truncate } from "../lib/format";

type Tab = "report" | "timeline" | "tools" | "findings";

export default function ScanDetailPage() {
  const { t, language } = useAccount();
  const { scanId } = useParams<{ scanId: string }>();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("report");
  const [liveEvents, setLiveEvents] = useState<ScanEvent[]>([]);
  const [liveState, setLiveState] = useState<{ status: string; stage: string; progress: number } | null>(null);
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [detailStepId, setDetailStepId] = useState<string | null>(null);
  const [streamNonce, setStreamNonce] = useState(0);
  const [streamPaused, setStreamPaused] = useState(false);
  const startedStream = useRef<string | null>(null);
  const liveStatusRef = useRef<string>("");
  const lastSeqRef = useRef<number>(0);

  const detail = useQuery({
    queryKey: ["scan", scanId],
    queryFn: () => api.scans.get(scanId as string),
    enabled: Boolean(scanId),
    // 进度由 SSE 推送，轮询只做兜底降频，减轻实时详情对数据库的压力。
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "running" || status === "queued" ? 5000 : false;
    },
    refetchIntervalInBackground: false,
  });

  const findings = useQuery({
    queryKey: ["findings", "scan", scanId],
    queryFn: () => api.findings.list({ scan_id: scanId, limit: 200 }),
    enabled: Boolean(scanId),
  });

  const action = useMutation({
    mutationFn: (kind: "cancel" | "retry") =>
      kind === "cancel" ? api.scans.cancel(scanId as string) : api.scans.retry(scanId as string),
    onSuccess: () => {
      toast.push(t("scans.toast_updated"), "success");
      queryClient.invalidateQueries({ queryKey: ["scan", scanId] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const scan = detail.data;
  const active = scan?.status === "running" || scan?.status === "queued";

  // 切换任务时重置事件游标，避免沿用上一个任务的序号而漏掉本次事件。
  useEffect(() => {
    lastSeqRef.current = 0;
  }, [scanId]);

  useEffect(() => {
    if (!scanId || !scan) return;
    if (!active) {
      startedStream.current = null;
      setLiveState(null);
      setStreamPaused(false);
      return;
    }
    if (startedStream.current === scanId) return;
    startedStream.current = scanId;
    liveStatusRef.current = scan.status;
    setStreamPaused(false);
    // 记录已处理的最大事件序号，断线重连时从该游标补齐，而不是从头重放。
    const persistedMax = scan.events.reduce((max, event) => Math.max(max, event.seq), 0);
    lastSeqRef.current = Math.max(lastSeqRef.current, persistedMax);
    const controller = new AbortController();
    let disposed = false;
    streamScan(scanId, {
      after: lastSeqRef.current,
      signal: controller.signal,
      onEvent: (event) => {
        lastSeqRef.current = Math.max(lastSeqRef.current, event.seq);
        setStreamPaused(false);
        setLiveEvents((current) =>
          current.some((item) => item.seq === event.seq) ? current : [...current, event],
        );
      },
      onState: (state) => {
        liveStatusRef.current = state.status;
        setStreamPaused(false);
        setLiveState(state);
      },
      onDone: () => {
        if (disposed) return;
        const stillActive =
          liveStatusRef.current === "running" || liveStatusRef.current === "queued" || !liveStatusRef.current;
        // 实时状态可能落后于新的查询结果，结束时清空，页面回到以轮询数据为准。
        setLiveState(null);
        queryClient.invalidateQueries({ queryKey: ["scan", scanId] });
        queryClient.invalidateQueries({ queryKey: ["findings", "scan", scanId] });
        // 过载时服务端可能提前断开，任务仍在运行时保留游标并自动重连。
        startedStream.current = null;
        setStreamPaused(stillActive);
        if (stillActive) {
          window.setTimeout(() => {
            if (!disposed) setStreamNonce((value) => value + 1);
          }, 5000);
        }
      },
    });
    return () => {
      disposed = true;
      controller.abort();
    };
    // 只按「任务是否活跃」与重连信号重建连接；排队切换到运行时不应中断流。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanId, active, streamNonce, queryClient]);

  const events = useMemo(() => {
    const merged = [...(scan?.events ?? []), ...liveEvents];
    const unique = new Map<number, ScanEvent>();
    merged.forEach((item) => unique.set(item.seq, item));
    return Array.from(unique.values()).sort((a, b) => a.seq - b.seq);
  }, [scan?.events, liveEvents]);

  if (detail.isLoading) {
    return (
      <div className="page">
        <div className="row">
          <span className="spinner" /> <span className="muted">{t("scan.detail.loading")}</span>
        </div>
      </div>
    );
  }

  if (detail.isError || !scan) {
    return (
      <div className="page">
        <div className="hint-box">
          {t("scan.detail.load_error", { error: (detail.error as Error)?.message ?? "" })}
        </div>
      </div>
    );
  }

  const terminal = scan.status === "completed" || scan.status === "failed" || scan.status === "cancelled";
  // 任务已结束时以接口数据为准，避免旧的实时状态覆盖最终结果。
  const status = terminal ? scan.status : liveState?.status ?? scan.status;
  const progress = terminal ? scan.progress : liveState?.progress ?? scan.progress;
  const stage = terminal ? scan.stage : liveState?.stage ?? scan.stage;
  const running = status === "running" || status === "queued";

  // 收起时保留上一条内容用于播放收起动画，展开新步骤时再替换。
  const detailStep = detailStepId ? scan.steps.find((item) => item.id === detailStepId) ?? null : null;
  const toggleStep = (id: string) => {
    if (openStep === id) {
      setOpenStep(null);
      return;
    }
    setOpenStep(id);
    setDetailStepId(id);
  };

  return (
    <div className="page">
      <PageHeader
        back="/scans"
        title={
          scan.mode === "web"
            ? scan.target_url || t("scan.detail.web_title")
            : t("scan.detail.source_title", { id: shortId(scan.source_version_id ?? "") })
        }
        subtitle={
          <span>
            {scan.objective || t("scan.detail.default_objective")} ·{" "}
            {t("scan.detail.created_at", { time: formatDateTime(scan.created_at, language) })}
            {running && streamPaused ? (
              <span style={{ marginLeft: 8, color: "#b88500" }}>{t("scan.detail.stream_paused")}</span>
            ) : null}
          </span>
        }
        actions={
          <>
            <button
              className="btn"
              onClick={async () => {
                try {
                  await downloadWithAuth(`/api/scans/${scan.id}/snapshot`, `snapshot-${shortId(scan.id)}.json`);
                } catch (err) {
                  toast.push((err as Error).message, "error");
                }
              }}
              disabled={!scan.snapshot || !Object.keys(scan.snapshot).length}
            >
              {t("scan.detail.download_snapshot")}
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  await downloadWithAuth(`/api/scans/${scan.id}/report.md`, `vulnhunter-report-${shortId(scan.id)}.md`);
                } catch (err) {
                  toast.push((err as Error).message, "error");
                }
              }}
              disabled={!scan.report_md}
            >
              {t("scan.detail.download_report")}
            </button>
            {running ? (
              <button className="btn btn-danger" onClick={() => action.mutate("cancel")}>
                {t("scan.detail.cancel_task")}
              </button>
            ) : (
              <button className="btn" onClick={() => action.mutate("retry")}>
                {t("scan.detail.rerun")}
              </button>
            )}
          </>
        }
      />

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row-between" style={{ marginBottom: 10 }}>
          <div className="row">
            <ScanStatusChip status={status} />
            <span className="muted" style={{ fontSize: 12 }}>
              {stage}
            </span>
            {scan.model ? <span className="chip chip-muted no-dot">{scan.model}</span> : null}
            {scan.stopped_reason ? (
              <span className="chip chip-warn no-dot">{truncate(scan.stopped_reason, 60)}</span>
            ) : null}
          </div>
          <div className="muted-2" style={{ fontSize: 11 }}>
            {t("scan.detail.progress_meta", {
              progress,
              steps: scan.steps_used,
              findings: scan.finding_count,
            })}{" "}
            {scan.tokens_in + scan.tokens_out} tokens
          </div>
        </div>
        <div className="progress">
          <span style={{ width: `${Math.max(2, progress)}%` }} />
        </div>
        {scan.error ? <div className="error-text">{scan.error}</div> : null}
      </div>

      <div className="segmented" style={{ marginBottom: 14 }}>
        <button className={tab === "report" ? "active" : ""} onClick={() => setTab("report")}>
          {t("scan.tab.report")}
        </button>
        <button className={tab === "timeline" ? "active" : ""} onClick={() => setTab("timeline")}>
          {t("scan.tab.timeline", { count: events.length })}
        </button>
        <button className={tab === "tools" ? "active" : ""} onClick={() => setTab("tools")}>
          {t("scan.tab.tools", { count: scan.steps.length })}
        </button>
        <button className={tab === "findings" ? "active" : ""} onClick={() => setTab("findings")}>
          {t("scan.tab.findings", { count: findings.data?.length ?? 0 })}
        </button>
      </div>

      {tab === "report" ? (
        <div className="card">
          {scan.report_md ? (
            <Markdown text={scan.report_md} />
          ) : (
            <EmptyState
              title={t(running ? "scan.report.generating" : "scan.report.none")}
              hint={t(running ? "scan.report.generating_hint" : "scan.report.none_hint")}
            />
          )}
        </div>
      ) : null}

      {tab === "timeline" ? (
        <div className="card">
          <div className="timeline">
            {events.map((event) => (
              <div
                key={event.seq}
                className={`timeline-item ${
                  event.kind === "done" ? "done" : event.kind === "warning" ? "warn" : event.kind === "error" ? "error" : ""
                }`}
              >
                <div className="timeline-msg">{event.message}</div>
                <div className="timeline-time">
                  #{event.seq} · {formatDateTime(event.created_at, language)}
                  {event.kind === "tool" ? ` · ${t("scan.timeline.tool")}` : ""}
                </div>
              </div>
            ))}
            {!events.length ? <EmptyState title={t("scan.timeline.empty")} /> : null}
          </div>
        </div>
      ) : null}

      {tab === "tools" ? (
        <div className="card" style={{ padding: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ paddingLeft: 18 }}>{t("scan.tools.step")}</th>
                <th>{t("scan.tools.tool")}</th>
                <th>{t("scan.tools.status")}</th>
                <th>{t("scan.tools.exit_code")}</th>
                <th>{t("scan.tools.duration")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {scan.steps.map((step: ScanStep) => {
                const isOpen = openStep === step.id;
                const showDetail = detailStep?.id === step.id;
                return (
                  <Fragment key={step.id}>
                    <tr
                      className={`step-row ${isOpen ? "open" : ""}`}
                      style={{ cursor: "pointer" }}
                      onClick={() => toggleStep(step.id)}
                    >
                      <td style={{ paddingLeft: 18 }} className="mono" data-label={t("scan.tools.step")}>
                        {step.seq}
                      </td>
                      <td className="strong" data-label={t("scan.tools.tool")}>{step.tool}</td>
                      <td data-label={t("scan.tools.status")}>{step.status}</td>
                      <td className="mono" data-label={t("scan.tools.exit_code")}>{step.exit_code ?? "-"}</td>
                      <td className="muted" data-label={t("scan.tools.duration")}>{formatDuration(step.duration_ms)}</td>
                      <td style={{ textAlign: "right", paddingRight: 18 }} className="muted">
                        {t(isOpen ? "scan.tools.collapse" : "scan.tools.expand")}
                      </td>
                    </tr>
                    {showDetail ? (
                      <tr className="step-detail-row">
                        <td colSpan={6}>
                          <Collapse open={isOpen}>
                            <div style={{ padding: "12px 18px 18px" }}>
                              <div className="side-label">{t("scan.tools.command")}</div>
                              <pre className="evidence-snippet" style={{ maxHeight: 120 }}>
                                {step.command}
                              </pre>
                              <div className="side-label" style={{ marginTop: 10 }}>
                                {t("scan.tools.output")}
                              </div>
                              <pre className="evidence-snippet" style={{ maxHeight: 420 }}>
                                {step.output || t("scan.tools.no_output")}
                              </pre>
                              {step.stderr ? (
                                <>
                                  <div className="side-label" style={{ marginTop: 10 }}>
                                    stderr
                                  </div>
                                  <pre className="evidence-snippet" style={{ maxHeight: 180 }}>
                                    {step.stderr}
                                  </pre>
                                </>
                              ) : null}
                            </div>
                          </Collapse>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {!scan.steps.length ? <EmptyState title={t("scan.tools.empty")} /> : null}
        </div>
      ) : null}

      {tab === "findings" ? (
        <div className="card" style={{ padding: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ paddingLeft: 18 }}>{t("scan.findings.th.finding")}</th>
                <th>{t("scan.findings.th.severity")}</th>
                <th>{t("scan.findings.th.evidence")}</th>
                <th>{t("scan.findings.th.status")}</th>
                <th>{t("scan.findings.th.location")}</th>
              </tr>
            </thead>
            <tbody>
              {(findings.data ?? []).map((finding) => (
                <tr key={finding.id}>
                  <td style={{ paddingLeft: 18 }} data-label={t("scan.findings.th.finding")}>
                    <Link className="strong" to={`/workspace?finding=${finding.id}`}>
                      {finding.title}
                    </Link>
                  </td>
                  <td data-label={t("scan.findings.th.severity")}>
                    <SeverityChip severity={finding.severity} />
                  </td>
                  <td className="muted" data-label={t("scan.findings.th.evidence")}>
                    {t("scan.findings.evidence_count", { count: finding.evidence_count })}
                    {finding.verified
                      ? ` · ${t("scan.findings.verified")}`
                      : ` · ${t("scan.findings.unverified")}`}
                  </td>
                  <td className="muted" data-label={t("scan.findings.th.status")}>
                    {findingStatusLabel(finding.status)}
                  </td>
                  <td className="mono" style={{ fontSize: 11 }} data-label={t("scan.findings.th.location")}>
                    {truncate(finding.location || "-", 50)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!(findings.data ?? []).length ? <EmptyState title={t("scan.findings.empty")} /> : null}
        </div>
      ) : null}

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <h3 className="card-title">{t("scan.coverage.title")}</h3>
        </div>
        <div className="stack">
          {Object.entries(scan.coverage ?? {}).map(([key, value]) => (
            <div key={key} className="row" style={{ alignItems: "flex-start" }}>
              <span className="muted" style={{ minWidth: 110 }}>
                {key}
              </span>
              <span style={{ fontSize: 12, wordBreak: "break-word" }}>
                {typeof value === "object" ? JSON.stringify(value, null, 0) : String(value)}
              </span>
            </div>
          ))}
          {!Object.keys(scan.coverage ?? {}).length ? <span className="muted">{t("scan.coverage.empty")}</span> : null}
        </div>
        {scan.snapshot && Object.keys(scan.snapshot).length ? (
          <>
            <div className="divider" />
            <div className="side-label">{t("scan.coverage.snapshot")}</div>
            <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.9 }}>
              {t("scan.coverage.final_url", {
                value: String((scan.snapshot as Record<string, unknown>).final_url ?? "-"),
              })}
              <br />
              {t("scan.coverage.status_code", {
                value: String((scan.snapshot as Record<string, unknown>).status_code ?? "-"),
              })}{" "}
              ·{" "}
              {t("scan.coverage.body_bytes", {
                value: String((scan.snapshot as Record<string, unknown>).body_bytes ?? "-"),
              })}{" "}
              ·{" "}
              {t("scan.coverage.fetched_at", {
                value: formatDateTime(
                  String((scan.snapshot as Record<string, unknown>).fetched_at ?? ""),
                  language,
                ),
              })}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
