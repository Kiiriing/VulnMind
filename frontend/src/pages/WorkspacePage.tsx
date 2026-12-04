import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { Finding, Severity } from "../api/types";
import { Collapse } from "../components/Collapse";
import { FindingPanel } from "../components/FindingPanel";
import { FuseButton } from "../components/FuseButton";
import { EmptyState } from "../components/PageHeader";
import { FindingStatusChip, Select, SeverityChip } from "../components/ui";
import { useToast } from "../lib/context";
import { SEVERITY_LABEL, SEVERITY_RANK, parseDate, relativeTime, truncate } from "../lib/format";
import { useResizableWidth } from "../lib/useResizableWidth";

const TABS: { key: string; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "open", label: "待处理" },
  { key: "deferred", label: "已暂缓" },
  { key: "accepted", label: "已接受修复" },
];

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function dayKey(value: string): string {
  const date = parseDate(value);
  if (!date) return value.slice(0, 10);
  const pad = (input: number) => String(input).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dayLabel(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, (month ?? 1) - 1, day ?? 1);
  const now = new Date();
  const startOfDay = (input: Date) =>
    new Date(input.getFullYear(), input.getMonth(), input.getDate()).getTime();
  const diff = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  if (diff > 1 && diff < 7) return `${WEEKDAYS[date.getDay()]} · ${month} 月 ${day} 日`;
  if (date.getFullYear() === now.getFullYear()) return `${month} 月 ${day} 日`;
  return `${year} 年 ${month} 月 ${day} 日`;
}

export default function WorkspacePage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState("open");
  const [severity, setSeverity] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});
  const [params] = useSearchParams();

  const [panelCollapsed, setPanelCollapsed] = useState(
    () => window.localStorage.getItem("vh.panelCollapsed") === "1",
  );
  const [panelAnimating, setPanelAnimating] = useState(false);
  const panelAnimTimer = useRef<number | null>(null);
  const panel = useResizableWidth({
    initial: 470,
    min: 340,
    max: Math.min(760, Math.round(window.innerWidth * 0.62)),
    storageKey: "vh.panelWidth",
    invert: true,
  });

  useEffect(
    () => () => {
      if (panelAnimTimer.current) window.clearTimeout(panelAnimTimer.current);
    },
    [],
  );

  const togglePanel = () => {
    setPanelAnimating(true);
    if (panelAnimTimer.current) window.clearTimeout(panelAnimTimer.current);
    panelAnimTimer.current = window.setTimeout(() => setPanelAnimating(false), 280);
    setPanelCollapsed((current) => {
      const next = !current;
      window.localStorage.setItem("vh.panelCollapsed", next ? "1" : "0");
      return next;
    });
  };

  const selectFinding = (id: string) => {
    setSelected(id);
    if (panelCollapsed) togglePanel();
  };

  useEffect(() => {
    const target = params.get("finding");
    if (target) {
      setSelected(target);
      setTab("all");
      return;
    }
    // 从带 finding 参数的链接回到问题队列时，默认回到待处理。
    setTab("open");
  }, [params]);

  const scans = useQuery({
    queryKey: ["scans", "active"],
    queryFn: () => api.scans.list({ limit: 12 }),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });

  const activeScan = useMemo(
    () => (scans.data ?? []).find((scan) => scan.status === "running" || scan.status === "queued"),
    [scans.data],
  );

  const findings = useQuery({
    queryKey: ["findings", "workspace"],
    queryFn: () => api.findings.list({ limit: 200 }),
    refetchInterval: activeScan ? 8000 : false,
    refetchIntervalInBackground: false,
  });

  // 新任务开始执行时，把往期仍未处理的问题自动归入「待处理」，并展开对应日期分组。
  const scanStatusRef = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const list = scans.data;
    if (!list) return;
    const previous = scanStatusRef.current;
    scanStatusRef.current = new Map(list.map((item) => [item.id, item.status]));
    if (!previous) return;
    const started = list.some((item) => {
      if (item.status !== "running" && item.status !== "queued") return false;
      const before = previous.get(item.id);
      return !before || before === "queued";
    });
    if (!started) return;
    const pending = (findings.data ?? []).filter((item) => item.status === "open");
    if (!pending.length) return;
    setTab("open");
    setExpandedDays({});
    toast.push(`新任务已开始，${pending.length} 个未处理问题已归入待处理`, "info");
  }, [scans.data, findings.data, toast]);

  const removeFinding = useMutation({
    mutationFn: (id: string) => api.findings.remove(id),
    onSuccess: (_result, id) => {
      toast.push("问题已删除", "success");
      queryClient.setQueryData<Finding[]>(["findings", "workspace"], (items) =>
        items ? items.filter((item) => item.id !== id) : items,
      );
      setSelected((current) => (current === id ? null : current));
      queryClient.invalidateQueries({ queryKey: ["findings"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["verifications"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const filtered = useMemo(() => {
    const items = findings.data ?? [];
    return items
      .filter((item) => (tab === "all" ? true : item.status === tab))
      .filter((item) => (severity ? item.severity === severity : true))
      .filter((item) => {
        if (!query.trim()) return true;
        const needle = query.trim().toLowerCase();
        return (
          item.title.toLowerCase().includes(needle) ||
          item.location.toLowerCase().includes(needle) ||
          item.category.toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => {
        const rank = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
        if (rank !== 0) return rank;
        return b.created_at.localeCompare(a.created_at);
      });
  }, [findings.data, tab, severity, query]);

  // 按问题挖掘日期分组，便于折叠回顾往期结果。
  const groups = useMemo(() => {
    const buckets = new Map<string, Finding[]>();
    for (const item of filtered) {
      const key = dayKey(item.created_at);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(item);
      else buckets.set(key, [item]);
    }
    return [...buckets.entries()]
      .sort((left, right) => right[0].localeCompare(left[0]))
      .map(([key, items], index) => ({
        key,
        label: dayLabel(key),
        items,
        pending: items.filter((item) => item.status === "open").length,
        severities: SEVERITY_ORDER.map((sev) => ({
          sev,
          count: items.filter((item) => item.severity === sev).length,
        })).filter((entry) => entry.count > 0),
        // 默认只展开最新一组，其余分组一律折叠。
        defaultOpen: index === 0,
      }));
  }, [filtered]);

  const isDayOpen = (group: { key: string; defaultOpen: boolean }) =>
    expandedDays[group.key] ?? group.defaultOpen;

  const pendingCount = (findings.data ?? []).filter((item) => item.status === "open").length;

  const activeFindingId = useMemo(() => {
    if (selected && filtered.some((item) => item.id === selected)) return selected;
    // 默认选中第一个已展开分组中的首条，避免详情指向被折叠的行。
    const firstOpen = groups.find((group) => expandedDays[group.key] ?? group.defaultOpen);
    return firstOpen?.items[0]?.id ?? filtered[0]?.id ?? null;
  }, [filtered, selected, groups, expandedDays]);

  const verifiedCount = (findings.data ?? []).filter((item) => item.verified).length;

  return (
    <div
      className={`workspace ${panelCollapsed ? "panel-collapsed" : ""} ${
        panel.dragging ? "panel-resizing" : ""
      } ${panelAnimating ? "panel-animating" : ""}`}
      style={
        { "--panel-width": `${panelCollapsed ? 46 : panel.width}px` } as CSSProperties
      }
    >
      <section className="queue">
        <div className="queue-head">
          <div className="queue-title-row">
            <h1 className="queue-title">问题队列</h1>
            <span className="muted-2" style={{ fontSize: 11.5 }}>
              共 {filtered.length} 条 · 待处理 {pendingCount} · 已核验 {verifiedCount}
            </span>
          </div>

          <div className="segmented">
            {TABS.map((item) => (
              <button
                key={item.key}
                className={tab === item.key ? "active" : ""}
                onClick={() => setTab(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="toolbar">
            <input
              className="input"
              placeholder="搜索标题、位置或分类"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Select
              value={severity}
              onChange={setSeverity}
              ariaLabel="按风险等级筛选"
              options={[
                { value: "", label: "全部风险" },
                { value: "critical", label: "严重" },
                { value: "high", label: "高危" },
                { value: "medium", label: "中危" },
                { value: "low", label: "低危" },
                { value: "info", label: "提示" },
              ]}
            />
            <span className="queue-meta">
              {activeScan ? (
                <Link to={`/scans/${activeScan.id}`} style={{ color: "var(--amber)" }}>
                  正在审查 · {activeScan.stage} {activeScan.progress}%
                </Link>
              ) : (
                <Link to="/scans" style={{ color: "var(--muted)" }}>
                  查看审查任务 →
                </Link>
              )}
            </span>
          </div>

          {activeScan ? (
            <div className="progress" style={{ marginTop: 12 }}>
              <span style={{ width: `${Math.max(3, activeScan.progress)}%` }} />
            </div>
          ) : null}
        </div>

        <div className="queue-table">
          <div className="queue-head-row">
            <div>问题</div>
            <div>风险</div>
            <div>状态</div>
            <div>发现时间</div>
            <div>操作</div>
          </div>

          {findings.isLoading ? (
            <div className="queue-empty">
              <span className="spinner" /> 载入中…
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              title={findings.data?.length ? "当前筛选条件下没有结果" : "还没有任何问题记录"}
              hint={
                findings.data?.length
                  ? "尝试切换状态或风险筛选。"
                  : "提交一个网址或源码包，Agent 会在沙箱中完成审查并把可核验的问题写入这里。"
              }
            />
          ) : (
            groups.map((group) => {
              const open = isDayOpen(group);
              return (
                <div key={group.key} className={`queue-group ${open ? "open" : ""}`}>
                  <button
                    type="button"
                    className="queue-group-head"
                    onClick={() =>
                      setExpandedDays((current) => ({ ...current, [group.key]: !open }))
                    }
                    aria-expanded={open}
                  >
                    <svg
                      className="queue-group-caret"
                      viewBox="0 0 24 24"
                      width="12"
                      height="12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                    <span className="queue-group-date">{group.label}</span>
                    <span className="queue-group-count">{group.items.length} 个问题</span>
                    {group.pending ? (
                      <span className="queue-group-pending">{group.pending} 待处理</span>
                    ) : null}
                    <span className="queue-sev">
                      {group.severities.map((entry) => (
                        <span
                          key={entry.sev}
                          className={entry.sev}
                          title={SEVERITY_LABEL[entry.sev]}
                        >
                          <i />
                          {entry.count}
                        </span>
                      ))}
                    </span>
                  </button>

                  <Collapse open={open}>
                    {group.items.map((item: Finding) => (
                      <div
                        key={item.id}
                        className={`queue-row ${item.id === activeFindingId ? "active" : ""}`}
                        onClick={() => selectFinding(item.id)}
                      >
                        <div className="queue-row-main">
                          <div className="row-title">{item.title}</div>
                          <div className="row-sub">
                            {truncate(item.location || "未定位到位置", 90)}
                            {item.category ? ` · ${item.category}` : ""}
                            {!item.verified ? " · 证据待确认" : ""}
                          </div>
                        </div>
                        <div>
                          <SeverityChip severity={item.severity} />
                        </div>
                        <div>
                          <FindingStatusChip status={item.status} />
                        </div>
                        <div className="row-cell">{relativeTime(item.created_at)}</div>
                        <div
                          className="queue-row-actions"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <FuseButton
                            label="删除"
                            undoLabel="撤销"
                            doneLabel="已删除"
                            color="var(--red)"
                            background="var(--panel-3)"
                            fuseColor="var(--red)"
                            size="sm"
                            radius={18}
                            undoWindow={3000}
                            fuse="outline"
                            fuseThickness={1.5}
                            commitOn="fuseEnd"
                            settle="reset"
                            disabled={removeFinding.isPending}
                            onFuseEnd={() => removeFinding.mutate(item.id)}
                            onUndo={() => toast.push("已取消删除", "info")}
                          />
                        </div>
                      </div>
                    ))}
                  </Collapse>
                </div>
              );
            })
          )}
        </div>
      </section>

      <div className="panel-wrap">
        {!panelCollapsed ? (
          <div
            className={`panel-resizer ${panel.dragging ? "dragging" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整详情栏宽度"
            title="拖动调整宽度，双击恢复默认"
            tabIndex={0}
            onPointerDown={panel.onPointerDown}
            onKeyDown={panel.onKeyDown}
            onDoubleClick={panel.reset}
          />
        ) : null}

        {panelCollapsed ? (
          <aside className="side-panel panel-rail">
            <button
              className="side-icon-btn panel-expand"
              onClick={togglePanel}
              title="展开详情栏"
              aria-label="展开详情栏"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 6l-6 6 6 6" />
              </svg>
            </button>
          </aside>
        ) : activeFindingId ? (
          <FindingPanel
            findingId={activeFindingId}
            onClose={() => setSelected(null)}
            onCollapse={togglePanel}
          />
        ) : (
          <aside className="side-panel">
            <div className="side-head">
              <div>
                <h2 className="side-head-title">补丁更改记录</h2>
                <div className="side-head-meta">
                  <span className="chip chip-muted no-dot">选中问题后显示</span>
                </div>
              </div>
              <div className="side-head-actions">
                <button
                  className="side-icon-btn"
                  onClick={togglePanel}
                  title="收起详情栏"
                  aria-label="收起详情栏"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                </button>
              </div>
            </div>
            <div className="side-body">
              <div className="hint-box" style={{ marginBottom: 14 }}>
                右栏按时间倒序展示当前问题的每个候选补丁：谁生成的、改了哪些文件、差异内容、
                是否被接受、本地验证结果。原始源码包始终可以下载。
              </div>
              <div className="side-label">一次完整的处理流程</div>
              <div className="timeline">
                <div className="timeline-item">
                  <div className="timeline-msg">1. 输入网址或上传 ZIP，Agent 在隔离沙箱中执行只读与低风险检查</div>
                </div>
                <div className="timeline-item">
                  <div className="timeline-msg">2. 报告列出可核验的问题、证据和执行过的工具</div>
                </div>
                <div className="timeline-item">
                  <div className="timeline-msg">3. 选中问题，关联源码，再生成候选补丁</div>
                </div>
                <div className="timeline-item done">
                  <div className="timeline-msg">4. 审阅差异，接受或放弃；下载 .patch 与修复包，在本地登记回归测试</div>
                </div>
              </div>
              <div className="divider" />
              <Link className="btn btn-primary btn-block" to="/agent">
                开始一次审查
              </Link>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
