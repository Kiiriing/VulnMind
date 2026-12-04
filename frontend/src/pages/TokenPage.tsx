import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, downloadWithAuth } from "../api/client";
import type { UsageActivity } from "../api/types";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { useToast } from "../lib/context";
import { formatDateTime } from "../lib/format";

type HeatMode = "daily" | "weekly" | "cumulative";
type RangeKey = "today" | "7d" | "30d" | "custom";

const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: "today", label: "今天" },
  { key: "7d", label: "7 天" },
  { key: "30d", label: "30 天" },
];

const HEAT_OPTIONS: { key: HeatMode; label: string }[] = [
  { key: "daily", label: "每天" },
  { key: "weekly", label: "每周" },
  { key: "cumulative", label: "累计总量" },
];

const WEEKDAY_LABELS = ["", "一", "", "三", "", "五", ""];

function formatTokens(value: number | null | undefined): string {
  const amount = Number(value) || 0;
  return amount.toLocaleString("zh-CN");
}

function formatTaskDuration(seconds: number): string {
  if (!seconds) return "—";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

function parseIsoDate(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function heatLevel(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  const ratio = value / max;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

interface HeatCell {
  key: string;
  blank: boolean;
  level: number;
  title: string;
  detail: string;
}

interface HeatWeek {
  key: string;
  label: string;
  cells: HeatCell[];
}

interface Heatmap {
  weeks: HeatWeek[];
  total: number;
}

function buildHeatmap(activity: UsageActivity | undefined, mode: HeatMode): Heatmap {
  if (!activity || !activity.days.length) {
    return { weeks: [], total: 0 };
  }
  const totals = new Map<string, number>();
  let total = 0;
  for (const day of activity.days) {
    totals.set(day.date, day.tokens);
    total += day.tokens;
  }

  const rangeStart = parseIsoDate(activity.start);
  const rangeEnd = parseIsoDate(activity.end);
  const gridStart = new Date(rangeStart);
  gridStart.setUTCDate(gridStart.getUTCDate() - gridStart.getUTCDay());

  interface RawWeek {
    start: Date;
    days: { date: string; tokens: number; inRange: boolean }[];
    weekTotal: number;
  }
  const rawWeeks: RawWeek[] = [];
  const cursor = new Date(gridStart);
  while (cursor.getTime() <= rangeEnd.getTime()) {
    const days: RawWeek["days"] = [];
    let weekTotal = 0;
    for (let index = 0; index < 7; index += 1) {
      const current = new Date(cursor);
      current.setUTCDate(current.getUTCDate() + index);
      const key = isoDate(current);
      const inRange =
        current.getTime() >= rangeStart.getTime() && current.getTime() <= rangeEnd.getTime();
      const tokens = inRange ? totals.get(key) ?? 0 : 0;
      days.push({ date: key, tokens, inRange });
      weekTotal += tokens;
    }
    rawWeeks.push({ start: new Date(cursor), days, weekTotal });
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }

  const dailyMax = Math.max(0, ...activity.days.map((day) => day.tokens));
  const weeklyMax = Math.max(0, ...rawWeeks.map((week) => week.weekTotal));
  let cumulative = 0;
  const cumulativeValues: number[][] = rawWeeks.map((week) =>
    week.days.map((day) => {
      if (day.inRange) cumulative += day.tokens;
      return cumulative;
    }),
  );
  const cumulativeMax = cumulative;

  const weeks: HeatWeek[] = rawWeeks.map((week, weekIndex) => {
    const inRangeDays = week.days.filter((day) => day.inRange);
    const first = inRangeDays[0];
    const last = inRangeDays[inRangeDays.length - 1];
    const weekRange = first && last ? `${first.date} ~ ${last.date}` : "";

    const cells: HeatCell[] = week.days.map((day, dayIndex) => {
      if (!day.inRange) {
        return {
          key: `${weekIndex}-${dayIndex}`,
          blank: true,
          level: 0,
          title: "",
          detail: "",
        };
      }
      if (mode === "weekly") {
        return {
          key: `${weekIndex}-${dayIndex}`,
          blank: false,
          level: heatLevel(week.weekTotal, weeklyMax),
          title: weekRange,
          detail:
            week.weekTotal > 0
              ? `本周 ${formatTokens(week.weekTotal)} Tokens`
              : "本周无消耗",
        };
      }
      if (mode === "cumulative") {
        const value = cumulativeValues[weekIndex][dayIndex];
        return {
          key: `${weekIndex}-${dayIndex}`,
          blank: false,
          level: heatLevel(value, cumulativeMax),
          title: day.date,
          detail: `累计 ${formatTokens(value)} Tokens`,
        };
      }
      return {
        key: `${weekIndex}-${dayIndex}`,
        blank: false,
        level: heatLevel(day.tokens, dailyMax),
        title: day.date,
        detail: day.tokens > 0 ? `${formatTokens(day.tokens)} Tokens` : "无消耗",
      };
    });

    return {
      key: `week-${weekIndex}`,
      label: "",
      cells,
    };
  });

  let lastMonth = -1;
  weeks.forEach((week, weekIndex) => {
    const firstInRange = rawWeeks[weekIndex].days.find((day) => day.inRange);
    if (!firstInRange) return;
    const month = parseIsoDate(firstInRange.date).getUTCMonth();
    if (month !== lastMonth) {
      week.label = `${month + 1}月`;
      lastMonth = month;
    }
  });

  return { weeks, total };
}

export default function TokenPage() {
  const toast = useToast();
  const [heatMode, setHeatMode] = useState<HeatMode>("daily");
  const [range, setRange] = useState<RangeKey>("7d");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [exporting, setExporting] = useState(false);
  const [heatTip, setHeatTip] = useState<{
    x: number;
    y: number;
    title: string;
    detail: string;
  } | null>(null);

  const summary = useQuery({
    queryKey: ["usage", "summary"],
    queryFn: api.usage.summary,
    refetchInterval: 30000,
  });
  const activity = useQuery({
    queryKey: ["usage", "activity"],
    queryFn: () => api.usage.activity(371),
  });
  const records = useQuery({
    queryKey: ["usage", "records", range, customStart, customEnd],
    queryFn: () =>
      api.usage.records({
        range,
        start: range === "custom" ? customStart : undefined,
        end: range === "custom" ? customEnd : undefined,
        limit: 200,
      }),
  });

  const heatmap = useMemo(
    () => buildHeatmap(activity.data, heatMode),
    [activity.data, heatMode],
  );

  const summaryData = summary.data;
  const callDays = summaryData?.call_days ?? [];
  const maxCalls = Math.max(1, ...callDays.map((day) => day.calls));
  const avgTokens =
    summaryData && summaryData.calls > 0
      ? Math.round(summaryData.total_tokens / summaryData.calls)
      : 0;
  const stats = [
    {
      label: "累计 Token 数",
      value: formatTokens(summaryData?.total_tokens),
      hint: summaryData
        ? `输入 ${formatTokens(summaryData.tokens_in)} · 输出 ${formatTokens(summaryData.tokens_out)}`
        : "统计全部模型调用",
    },
    {
      label: "Token 使用峰值",
      value: formatTokens(summaryData?.peak_day_tokens),
      hint: summaryData?.peak_day ? `${summaryData.peak_day} 单日消耗` : "暂无消耗记录",
    },
    {
      label: "最长任务用时",
      value: formatTaskDuration(summaryData?.longest_task_seconds ?? 0),
      hint: "已完成审查任务的最长耗时",
    },
    {
      label: "模型调用次数",
      value: `${(summaryData?.calls ?? 0).toLocaleString("zh-CN")} 次`,
      hint: "审查与补丁生成的模型调用总数",
    },
    {
      label: "当前连续天数",
      value: `${summaryData?.current_streak_days ?? 0} 天`,
      hint: "截至今天的连续使用",
    },
  ];

  function applyPreset(key: RangeKey) {
    setRange(key);
    setCustomStart("");
    setCustomEnd("");
  }

  function handleDateChange(kind: "start" | "end", value: string) {
    if (kind === "start") setCustomStart(value);
    else setCustomEnd(value);
    setRange("custom");
  }

  async function handleExport() {
    setExporting(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadWithAuth(
        api.usage.exportUrl({
          range,
          start: range === "custom" ? customStart : undefined,
          end: range === "custom" ? customEnd : undefined,
        }),
        `token-usage-${stamp}.csv`,
      );
    } catch (error) {
      toast.push((error as Error).message || "导出失败", "error");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="page usage-page page-fill">
      <PageHeader
        title="Token 用量"
        subtitle="记录每一次模型调用消耗的 Token，按天汇总使用趋势，并按时间范围查看明细。"
        actions={
          <span className="chip chip-muted no-dot">
            {summaryData ? `${summaryData.calls} 次模型调用` : "统计中"}
          </span>
        }
      />

      <div className="usage-stats">
        {stats.map((item, index) => (
          <div
            className="usage-stat"
            key={item.label}
            style={{ animationDelay: `${index * 45}ms` }}
          >
            <span className="usage-stat-label">{item.label}</span>
            <strong className="usage-stat-value">{item.value}</strong>
            <span className="usage-stat-hint">{item.hint}</span>
          </div>
        ))}
      </div>

      <div className="usage-activity-grid">
        <div className="card usage-activity">
        <div className="usage-card-head">
          <div>
            <h2 className="card-title">Token 活动</h2>
            <span className="usage-sub">
              近一年共消耗 {formatTokens(heatmap.total)} Tokens
            </span>
          </div>
          <div className="segmented">
            {HEAT_OPTIONS.map((option) => (
              <button
                key={option.key}
                className={heatMode === option.key ? "active" : ""}
                onClick={() => setHeatMode(option.key)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {activity.isError ? (
          <div className="hint-box">{(activity.error as Error)?.message || "活动数据加载失败"}</div>
        ) : heatmap.weeks.length ? (
          <>
            <div className="hm-scroll">
              <div className="hm-wrap">
                <div className="hm-days">
                  {WEEKDAY_LABELS.map((label, index) => (
                    <span key={index}>{label}</span>
                  ))}
                </div>
                <div className="hm-main">
                  <div className="hm-months">
                    {heatmap.weeks.map((week) => (
                      <span className="hm-month" key={week.key}>
                        {week.label}
                      </span>
                    ))}
                  </div>
                  <div className="hm-grid">
                    {heatmap.weeks.map((week, weekIndex) =>
                      week.cells.map((cell, cellIndex) =>
                        cell.blank ? (
                          <span className="hm-cell blank" key={cell.key} />
                        ) : (
                          <span
                            className={`hm-cell l${cell.level}`}
                            key={cell.key}
                            style={{ animationDelay: `${(weekIndex * 7 + cellIndex) * 1.5}ms` }}
                            onMouseEnter={(event) => {
                              const rect = event.currentTarget.getBoundingClientRect();
                              setHeatTip({
                                x: Math.min(
                                  Math.max(rect.left + rect.width / 2, 96),
                                  window.innerWidth - 96,
                                ),
                                y: rect.top - 8,
                                title: cell.title,
                                detail: cell.detail,
                              });
                            }}
                            onMouseLeave={() => setHeatTip(null)}
                          />
                        ),
                      ),
                    )}
                  </div>
                </div>
              </div>
            </div>
            <div className="hm-legend">
              <span>少</span>
              {[0, 1, 2, 3, 4].map((level) => (
                <span className={`hm-cell l${level}`} key={level} />
              ))}
              <span>多</span>
            </div>
          </>
        ) : (
          <div className="hm-skeleton">
            <span className="spinner" />
            <span className="muted">正在汇总活动数据…</span>
          </div>
        )}
        </div>

        <div className="card usage-calls">
          <div className="usage-calls-head">
            <div>
              <h2 className="card-title">模型调用</h2>
              <span className="usage-sub">近 7 天调用分布</span>
            </div>
            <span className="usage-calls-badge">
              {summaryData ? `${summaryData.calls_7d} 次 / 7天` : "—"}
            </span>
          </div>

          <div className="usage-calls-hero">
            <strong>{(summaryData?.calls ?? 0).toLocaleString("zh-CN")}</strong>
            <span>次调用</span>
          </div>

          <div className="usage-calls-body">
            <div className="usage-calls-chart">
              {callDays.map((day) => {
                const pct =
                  maxCalls > 0
                    ? Math.max(
                        (day.calls / maxCalls) * 100,
                        day.calls > 0 ? 12 : 3,
                      )
                    : 3;
                return (
                  <div className="usage-calls-col" key={day.date} title={`${day.date} · ${day.calls} 次`}>
                    <div className="usage-calls-track">
                      <span className="usage-calls-bar" style={{ height: `${pct}%` }} />
                    </div>
                    <span className="usage-calls-day">
                      {["日", "一", "二", "三", "四", "五", "六"][
                        parseIsoDate(day.date).getUTCDay()
                      ]}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="usage-calls-split">
              <div className="usage-calls-item">
                <span className="usage-calls-dot scan" />
                <span>审查任务</span>
                <strong>{(summaryData?.scan_calls ?? 0).toLocaleString("zh-CN")}</strong>
              </div>
              <div className="usage-calls-item">
                <span className="usage-calls-dot patch" />
                <span>补丁生成</span>
                <strong>{(summaryData?.patch_calls ?? 0).toLocaleString("zh-CN")}</strong>
              </div>
            </div>
          </div>

          <div className="usage-calls-foot">
            平均每次调用消耗 {avgTokens.toLocaleString("zh-CN")} Tokens
          </div>
        </div>
      </div>

      <div
        className="card usage-detail"
        style={{ flex: "1 1 0", minHeight: 260, display: "flex", flexDirection: "column" }}
      >
        <div className="usage-detail-head">
          <div className="segmented">
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.key}
                className={range === option.key ? "active" : ""}
                onClick={() => applyPreset(option.key)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="usage-range">
            <input
              type="date"
              className="input usage-date"
              value={customStart}
              aria-label="开始日期"
              onChange={(event) => handleDateChange("start", event.target.value)}
            />
            <span className="muted-2">至</span>
            <input
              type="date"
              className="input usage-date"
              value={customEnd}
              aria-label="结束日期"
              onChange={(event) => handleDateChange("end", event.target.value)}
            />
            {range === "custom" ? (
              <button className="field-link" onClick={() => applyPreset("7d")}>
                清除
              </button>
            ) : null}
          </div>
          <div className="usage-detail-actions">
            <span className="usage-count">
              {records.data
                ? `${records.data.total} 条 · ${formatTokens(records.data.total_tokens)} Tokens`
                : ""}
            </span>
            <button className="btn btn-sm" onClick={handleExport} disabled={exporting}>
              <svg
                viewBox="0 0 24 24"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 3v10m0 0 4-4m-4 4-4-4M5 19h14" />
              </svg>
              {exporting ? "导出中…" : "导出明细"}
            </button>
          </div>
        </div>

        <div className="table-scroll">
        {records.isError ? (
          <div className="table-empty">
            {(records.error as Error)?.message || "用量明细加载失败"}
          </div>
        ) : records.isLoading ? (
          <div className="table-empty">
            <span className="spinner" /> 读取用量明细…
          </div>
        ) : records.data && records.data.items.length ? (
          <table className="data-table usage-table">
            <colgroup>
              <col style={{ width: "172px" }} />
              <col />
              <col style={{ width: "150px" }} />
              <col style={{ width: "185px" }} />
            </colgroup>
            <thead>
              <tr>
                <th>时间</th>
                <th>使用记录</th>
                <th>模型名称</th>
                <th>Token 消耗</th>
              </tr>
            </thead>
            <tbody>
              {records.data.items.map((item) => (
                <tr key={item.id}>
                  <td className="muted mono">{formatDateTime(item.created_at)}</td>
                  <td>
                    <div className="usage-note">
                      <span className={`usage-kind ${item.kind}`}>{item.kind_label}</span>
                      <span className="usage-note-text" title={item.note}>
                        {item.note || "模型调用"}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span className="cell-clip mono muted" title={item.model}>
                      {item.model || "—"}
                    </span>
                  </td>
                  <td>
                    <span className="mono usage-tokens">
                      {item.tokens_total.toLocaleString("zh-CN")}
                    </span>
                    <span className="usage-token-split">
                      输入 {(item.tokens_in || 0).toLocaleString("zh-CN")} · 输出{" "}
                      {(item.tokens_out || 0).toLocaleString("zh-CN")}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState
            title="所选时间段没有消耗记录"
            hint="发起一次模型审查或生成补丁后，这里会按调用逐条记录。"
          />
        )}
        </div>
      </div>

      {heatTip ? (
        <div
          className="hm-tooltip"
          style={{ left: heatTip.x, top: heatTip.y }}
          role="tooltip"
        >
          <span className="hm-tooltip-title">{heatTip.title}</span>
          <span className="hm-tooltip-value">{heatTip.detail}</span>
        </div>
      ) : null}
    </div>
  );
}
