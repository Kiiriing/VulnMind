import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { Finding, Severity } from "../api/types";
import { Collapse } from "../components/Collapse";
import { FindingPanel } from "../components/FindingPanel";
import { FuseButton } from "../components/FuseButton";
import { EmptyState } from "../components/PageHeader";
import { FindingStatusChip, Select, SeverityChip } from "../components/ui";
import { useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { SEVERITY_RANK, parseDate, severityLabel } from "../lib/format";
import { translate } from "../lib/i18n";
import { useMediaQuery } from "../lib/useMediaQuery";
import { useLayoutContext } from "../lib/layoutContext";
import { useResizableWidth } from "../lib/useResizableWidth";

const TABS: { key: string; labelKey: string }[] = [
  { key: "all", labelKey: "workspace.tab.all" },
  { key: "open", labelKey: "workspace.tab.open" },
  { key: "deferred", labelKey: "workspace.tab.deferred" },
  { key: "accepted", labelKey: "workspace.tab.accepted" },
];

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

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
  if (diff === 0) return translate("workspace.day.today");
  if (diff === 1) return translate("workspace.day.yesterday");
  if (diff > 1 && diff < 7)
    return translate("workspace.day.weekday_day", {
      weekday: translate(`workspace.weekday.${date.getDay()}`),
      month,
      day,
    });
  if (date.getFullYear() === now.getFullYear()) return translate("workspace.day.md", { month, day });
  return translate("workspace.day.ymd", { year, month, day });
}

function clockTime(value: string): string {
  const date = parseDate(value);
  if (!date) return "-";
  const pad = (input: number) => String(input).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fullTime(value: string): string {
  const date = parseDate(value);
  if (!date) return "-";
  const pad = (input: number) => String(input).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** 风险图形：与文字标签同时存在，不依赖颜色单独传达。 */
function SeverityGlyph({ severity }: { severity: Severity }) {
  const { t } = useAccount();
  const label = severityLabel(severity);
  const isTriangle = severity === "critical" || severity === "high" || severity === "medium";
  return (
    <span
      className={`sev-glyph sev-glyph--${severity}`}
      role="img"
      aria-label={t("workspace.risk_aria", { label })}
      title={label}
    >
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
        {isTriangle ? (
          <>
            <path d="M10 3.2 17.4 16.4H2.6L10 3.2Z" />
            <path d="M10 8v3.6" strokeLinecap="round" />
            <circle cx="10" cy="14" r="0.6" fill="currentColor" stroke="none" />
          </>
        ) : (
          <>
            <circle cx="10" cy="10" r="7.2" />
            <path d="M10 9.2v4" strokeLinecap="round" />
            <circle cx="10" cy="6.8" r="0.6" fill="currentColor" stroke="none" />
          </>
        )}
      </svg>
    </span>
  );
}

function InvalidFinding({ findingId, onBack }: { findingId: string; onBack: () => void }) {
  const { t } = useAccount();
  return (
    <aside className="side-panel" aria-label={t("workspace.detail_aria")}>
      <div className="side-body">
        <div className="panel-state panel-state--error">
          <span className="panel-state-title">{t("workspace.invalid.title")}</span>
          <span className="panel-state-hint">
            {t("workspace.invalid.hint", { id: findingId })}
          </span>
          <button type="button" className="btn btn-sm btn-primary" onClick={onBack}>
            {t("workspace.invalid.back")}
          </button>
        </div>
      </div>
    </aside>
  );
}

export default function WorkspacePage() {
  const { t } = useAccount();
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { sidebarWidth } = useLayoutContext();
  const isNarrow = useMediaQuery("(max-width: 959px)");
  const isPhone = useMediaQuery("(max-width: 767px)");

  const [tab, setTab] = useState("open");
  const [severity, setSeverity] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});
  const [params] = useSearchParams();
  const deepLinkId = params.get("finding");
  const [detailOpen, setDetailOpen] = useState(() => Boolean(deepLinkId));
  const returnAllRef = useRef(false);
  const historyPushed = useRef(false);
  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;
  const layerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const [panelCollapsed, setPanelCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("vh.panelCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const [panelAnimating, setPanelAnimating] = useState(false);
  const panelAnimTimer = useRef<number | null>(null);
  const panel = useResizableWidth({
    initial: 470,
    min: 340,
    max: 760,
    storageKey: "vh.panelWidth",
    invert: true,
    responsiveInitial: (viewport) =>
      viewport >= 1800 ? 640 : viewport >= 1440 ? 480 : viewport >= 1024 ? 416 : 470,
    maxForViewport: (viewport) => {
      if (viewport <= 959) return Math.min(560, Math.max(340, Math.round(viewport * 0.6)));
      const nav = viewport >= 1200 ? sidebarWidth : 64;
      return Math.max(340, Math.min(760, viewport - nav - 520));
    },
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
      try {
        window.localStorage.setItem("vh.panelCollapsed", next ? "1" : "0");
      } catch {
        // 存储不可用时仅本次会话生效
      }
      return next;
    });
  };

  // 深链接进入：沿用「全部」标签并展示指定详情；无效记录保持错误提示。
  useEffect(() => {
    const target = params.get("finding");
    if (target) {
      setTab("all");
      setSeverity("");
      setQuery("");
      setSelected(target);
      setDetailOpen(true);
      return;
    }
    setTab(returnAllRef.current ? "all" : "open");
    returnAllRef.current = false;
  }, [params]);

  // 窄屏细节关闭：清除临时打开的详情状态，不影响桌面分栏偏好。
  useEffect(() => {
    if (!isNarrow && detailOpen) setDetailOpen(false);
  }, [isNarrow, detailOpen]);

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
    toast.push(t("workspace.toast.new_scan", { count: pending.length }), "info");
  }, [scans.data, findings.data, toast]);

  const removeFinding = useMutation({
    mutationFn: (id: string) => api.findings.remove(id),
    onSuccess: (_result, id) => {
      toast.push(t("workspace.toast.deleted"), "success");
      queryClient.setQueryData<Finding[]>(["findings", "workspace"], (items) =>
        items ? items.filter((item) => item.id !== id) : items,
      );
      setSelected((current) => (current === id ? null : current));
      if (isNarrow) {
        setDetailOpen(false);
        if (historyPushed.current) {
          historyPushed.current = false;
          window.history.back();
        }
      }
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

  const allItems = findings.data ?? [];
  const tabCounts: Record<string, number> = {
    all: allItems.length,
    open: allItems.filter((item) => item.status === "open").length,
    deferred: allItems.filter((item) => item.status === "deferred").length,
    accepted: allItems.filter((item) => item.status === "accepted").length,
  };
  const pendingCount = tabCounts.open;
  const verifiedCount = allItems.filter((item) => item.verified).length;

  const deepLinkTarget = deepLinkId
    ? filtered.find((item) => item.id === deepLinkId) ?? null
    : null;
  const deepLinkInvalid = Boolean(deepLinkId && findings.data && !deepLinkTarget);
  const visibleSelected =
    selected && filtered.some((item) => item.id === selected) ? selected : null;

  // 筛选后原选中项不可见时回退到可见记录；深链接生效时只认目标记录。
  const activeFindingId = deepLinkId
    ? deepLinkInvalid
      ? null
      : deepLinkTarget?.id ?? null
    : visibleSelected ?? filtered[0]?.id ?? null;

  const clearFilters = () => {
    setTab("all");
    setSeverity("");
    setQuery("");
  };

  const clearDeepLink = useCallback(() => {
    returnAllRef.current = true;
    setDetailOpen(false);
    navigate("/workspace", { replace: true });
  }, [navigate]);

  const openFinding = (id: string) => {
    setSelected(id);
    if (deepLinkId) {
      // 深链接打开后切换目标：直接替换链接并保持详情打开。
      navigate(`/workspace?finding=${encodeURIComponent(id)}`, { replace: true });
      return;
    }
    if (isNarrow) {
      setDetailOpen(true);
      if (!historyPushed.current) {
        try {
          window.history.pushState(
            { ...(window.history.state || {}), vhWorkspaceDetail: true },
            "",
          );
          historyPushed.current = true;
        } catch {
          // 浏览器限制历史操作时仍可通过返回按钮关闭
        }
      }
    } else if (panelCollapsed) {
      togglePanel();
    }
  };

  const closeDetail = useCallback(() => {
    if (historyPushed.current) {
      historyPushed.current = false;
      setDetailOpen(false);
      window.history.back();
      return;
    }
    if (params.get("finding")) {
      returnAllRef.current = true;
      setDetailOpen(false);
      navigate("/workspace", { replace: true });
      return;
    }
    setDetailOpen(false);
  }, [navigate, params]);

  // 浏览器返回与抽屉/全屏详情关闭保持一致。
  useEffect(() => {
    if (!isNarrow) return;
    const onPop = () => {
      if (historyPushed.current) {
        historyPushed.current = false;
        setDetailOpen(false);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [isNarrow]);

  // 窄屏详情层：Escape 关闭、焦点移入并限制在层内、关闭后回到触发项。
  useEffect(() => {
    if (!isNarrow || !detailOpen) return;
    const layer = layerRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusableSelector =
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusFirst = () => {
      // 焦点移入详情层容器，键盘 Tab 再进入首个可操作控件，避免打开即出现焦点环噪点。
      layer?.focus();
    };
    const timer = window.setTimeout(focusFirst, 30);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDetail();
        return;
      }
      if (event.key !== "Tab" || !layer) return;
      const elements = Array.from(layer.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (el) => el.offsetParent !== null,
      );
      if (!elements.length) return;
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown);
      const id = selectedRef.current;
      const row = id ? rowRefs.current.get(id) : null;
      if (row && document.contains(row)) row.focus();
      else if (previous && document.contains(previous)) previous.focus();
    };
  }, [isNarrow, detailOpen, closeDetail]);

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openFinding(id);
    }
  };

  let detailContent: ReactNode = null;
  if (deepLinkInvalid && deepLinkId) {
    detailContent = <InvalidFinding findingId={deepLinkId} onBack={clearDeepLink} />;
  } else if (activeFindingId) {
    detailContent = (
      <FindingPanel
        key={activeFindingId}
        findingId={activeFindingId}
        variant={isNarrow ? (isPhone ? "full" : "drawer") : "panel"}
        onClose={isNarrow ? closeDetail : undefined}
        onCollapse={!isNarrow ? togglePanel : undefined}
        onDelete={isNarrow ? () => removeFinding.mutate(activeFindingId) : undefined}
        deleting={removeFinding.isPending}
      />
    );
  } else {
    detailContent = (
      <aside className="side-panel">
        <div className="side-head">
          <div>
            <h2 className="side-head-title">{t("workspace.detail_aria")}</h2>
            <div className="side-head-meta">
              <span className="chip chip-muted no-dot">{t("workspace.empty.selected")}</span>
            </div>
          </div>
        </div>
        <div className="side-body">
          <div className="hint-box">{t("workspace.empty.desc")}</div>
          <div className="side-label side-label--strong" style={{ marginTop: 20 }}>
            {t("workspace.empty.flow_title")}
          </div>
          <div className="timeline">
            <div className="timeline-item">
              <div className="timeline-msg">{t("workspace.empty.step1")}</div>
            </div>
            <div className="timeline-item">
              <div className="timeline-msg">{t("workspace.empty.step2")}</div>
            </div>
            <div className="timeline-item">
              <div className="timeline-msg">{t("workspace.empty.step3")}</div>
            </div>
            <div className="timeline-item done">
              <div className="timeline-msg">{t("workspace.empty.step4")}</div>
            </div>
          </div>
          <Link className="btn btn-primary btn-block" to="/agent" style={{ marginTop: 16 }}>
            {t("workspace.empty.start")}
          </Link>
        </div>
      </aside>
    );
  }

  return (
    <div
      className={`workspace ${panelCollapsed ? "panel-collapsed" : ""} ${
        panel.dragging ? "panel-resizing" : ""
      } ${panelAnimating ? "panel-animating" : ""} ${isNarrow ? "workspace--narrow" : ""}`}
      style={{ "--panel-width": `${panelCollapsed ? 46 : panel.width}px` } as CSSProperties}
    >
      <section className="queue" aria-label={t("workspace.queue_aria")}>
        <div className="queue-head">
          <div className="queue-kicker" aria-hidden="true">
            <span className="queue-kicker-mark" />
            <span>TRIAGE CONSOLE</span>
            <span className="queue-kicker-sep">/</span>
            <span>{t("workspace.kicker")}</span>
          </div>
          <div className="queue-title-row">
            <h1 className="queue-title">{t("workspace.title")}</h1>
            <span className="queue-stats tabular">
              <span className="queue-stat">
                <strong>{filtered.length}</strong>
                <span>{t("workspace.stat.records")}</span>
              </span>
              <span className="queue-stat queue-stat--pending">
                <strong>{pendingCount}</strong>
                <span>{t("workspace.stat.pending")}</span>
              </span>
              <span className="queue-stat queue-stat--verified">
                <strong>{verifiedCount}</strong>
                <span>{t("workspace.stat.verified")}</span>
              </span>
            </span>
            <span className="queue-title-link">
              {activeScan ? (
                <Link to={`/scans/${activeScan.id}`} className="queue-progress-link">
                  {t("workspace.active_scan", {
                    stage: activeScan.stage,
                    progress: activeScan.progress,
                  })}
                </Link>
              ) : (
                <Link to="/scans">{t("workspace.view_scans")}</Link>
              )}
            </span>
          </div>

          <div className="queue-tabs" role="tablist" aria-label={t("workspace.tabs_aria")}>
            {TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={tab === item.key}
                className={tab === item.key ? "active" : ""}
                onClick={() => setTab(item.key)}
              >
                {t(item.labelKey)}
                {item.key !== "all" && tabCounts[item.key] > 0 ? (
                  <span className="queue-tab-count tabular">{tabCounts[item.key]}</span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="toolbar queue-toolbar">
            <div className="queue-search">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" />
                <path d="m16 16 4 4" />
              </svg>
              <input
                className="input"
                placeholder={t("workspace.search_placeholder")}
                aria-label={t("workspace.search_aria")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <Select
              value={severity}
              onChange={setSeverity}
              ariaLabel={t("workspace.filter.aria")}
              className="queue-risk-select"
              options={[
                { value: "", label: t("workspace.filter.all") },
                { value: "critical", label: severityLabel("critical") },
                { value: "high", label: severityLabel("high") },
                { value: "medium", label: severityLabel("medium") },
                { value: "low", label: severityLabel("low") },
                { value: "info", label: severityLabel("info") },
              ]}
            />
          </div>

          {activeScan ? (
            <div className="progress" style={{ marginTop: 12 }}>
              <span style={{ width: `${Math.max(3, activeScan.progress)}%` }} />
            </div>
          ) : null}
        </div>

        <div className="queue-table">
          <div className="queue-head-row" aria-hidden="true">
            <div>{t("workspace.head.finding")}</div>
            <div className="queue-col-risk">{t("workspace.head.risk")}</div>
            <div className="queue-col-status">{t("workspace.head.status")}</div>
            <div className="queue-col-time">{t("workspace.head.time")}</div>
            <div className="queue-col-actions">{t("workspace.head.actions")}</div>
          </div>

          {findings.isLoading ? (
            <div className="queue-empty">
              <span className="spinner" /> {t("workspace.loading")}
            </div>
          ) : filtered.length === 0 ? (
            findings.data?.length ? (
              <div className="queue-empty queue-empty--filtered">
                <strong>{t("workspace.filtered.title")}</strong>
                <span>{t("workspace.filtered.hint")}</span>
                <button type="button" className="btn btn-sm" onClick={clearFilters}>
                  {t("workspace.filtered.clear")}
                </button>
              </div>
            ) : (
              <EmptyState title={t("workspace.empty.title")} hint={t("workspace.empty.hint")} />
            )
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
                      aria-hidden="true"
                    >
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                    <span className="queue-group-date">{group.label}</span>
                    {group.pending ? (
                      <span className="queue-group-pending">
                        {t("workspace.group.pending", { count: group.pending })}
                      </span>
                    ) : (
                      <span className="queue-group-count tabular">{group.items.length}</span>
                    )}
                    <span className="queue-sev" aria-hidden="true">
                      {group.severities.map((entry) => (
                        <span
                          key={entry.sev}
                          className={entry.sev}
                          title={severityLabel(entry.sev)}
                        >
                          <i />
                          {entry.count}
                        </span>
                      ))}
                    </span>
                  </button>

                  <Collapse open={open}>
                    {group.items.map((item: Finding) => {
                      const active = item.id === activeFindingId;
                      return (
                        <div
                          key={item.id}
                          ref={(node) => {
                            if (node) rowRefs.current.set(item.id, node);
                            else rowRefs.current.delete(item.id);
                          }}
                          className={`queue-row ${active ? "active" : ""}`}
                          role="button"
                          tabIndex={0}
                          aria-current={active ? "true" : undefined}
                          aria-label={t("workspace.row.aria", {
                            severity: severityLabel(item.severity),
                            title: item.title,
                            location: item.location || t("workspace.row.unlocated"),
                          })}
                          data-finding-id={item.id}
                          onClick={() => openFinding(item.id)}
                          onKeyDown={(event) => handleRowKeyDown(event, item.id)}
                        >
                          <div className="queue-row-main">
                            <div className="row-title">{item.title}</div>
                            <div className="row-sub">
                              <span className="row-path" title={item.location || undefined}>
                                {item.location || t("workspace.row.unlocated")}
                              </span>
                              {item.category ? <span className="row-category"> · {item.category}</span> : null}
                              {!item.verified ? (
                                <span className="row-pending"> · {t("workspace.row.pending_evidence")}</span>
                              ) : null}
                              <span className="row-time-inline" title={fullTime(item.created_at)}>
                                {" · "}
                                {clockTime(item.created_at)}
                              </span>
                            </div>
                          </div>
                          <div className="queue-cell queue-col-risk">
                            <span className="sev-chip">
                              <SeverityChip severity={item.severity} />
                            </span>
                            <span className="sev-mobile">
                              <SeverityGlyph severity={item.severity} />
                            </span>
                          </div>
                          <div className="queue-cell queue-col-status">
                            <FindingStatusChip status={item.status} />
                          </div>
                          <div className="queue-cell queue-col-time row-cell" title={fullTime(item.created_at)}>
                            {clockTime(item.created_at)}
                          </div>
                          <div
                            className="queue-cell queue-col-actions queue-row-actions"
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                          >
                            <FuseButton
                              label={t("workspace.row.delete")}
                              undoLabel={t("workspace.row.undo")}
                              doneLabel={t("workspace.row.deleted")}
                              color="var(--danger)"
                              background="var(--panel-3)"
                              fuseColor="var(--danger)"
                              radius={18}
                              undoWindow={3000}
                              fuseThickness={1.5}
                              disabled={removeFinding.isPending}
                              onFuseEnd={() => removeFinding.mutate(item.id)}
                              onUndo={() => toast.push(t("workspace.toast.undo"), "info")}
                            />
                            <svg className="row-chevron" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M9.5 6l6 6-6 6" />
                            </svg>
                          </div>
                        </div>
                      );
                    })}
                  </Collapse>
                </div>
              );
            })
          )}
        </div>
      </section>

      {!isNarrow ? (
        <div className="panel-wrap">
          {!panelCollapsed ? (
            <div
              className={`panel-resizer ${panel.dragging ? "dragging" : ""}`}
              role="separator"
              aria-orientation="vertical"
              aria-label={t("workspace.resize_aria")}
              title={t("workspace.resize_title")}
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
                title={t("workspace.expand")}
                aria-label={t("workspace.expand")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 6l-6 6 6 6" />
                </svg>
              </button>
            </aside>
          ) : (
            detailContent
          )}
        </div>
      ) : detailOpen ? (
        <div
          ref={layerRef}
          className={`detail-layer detail-layer--${isPhone ? "full" : "drawer"}`}
          role="dialog"
          aria-modal="true"
          aria-label={t("workspace.detail_aria")}
          tabIndex={-1}
        >
          {!isPhone ? (
            <div className="detail-backdrop" onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeDetail();
            }} />
          ) : null}
          <div className="detail-surface">{detailContent}</div>
        </div>
      ) : null}
    </div>
  );
}
