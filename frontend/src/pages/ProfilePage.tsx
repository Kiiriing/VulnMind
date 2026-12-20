import { Fragment, useMemo, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api, downloadWithAuth } from "../api/client";
import type { UsageActivity, UsageRecord } from "../api/types";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { AvatarCropperDialog } from "../components/AvatarCropper";
import { UserAvatar } from "../components/UserAvatar";
import { useAuth, useHealth, useToast } from "../lib/context";
import { useAccount } from "../lib/account";
import { CountUp } from "../components/reactbits";
import { formatDateTime, formatNumber } from "../lib/format";

type HeatMode = "daily" | "weekly" | "cumulative";

function formatPointsAmount(value: number, language: string): string {
  const locale = language === "zh" ? "zh-CN" : "en-US";
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
type RangeKey = "today" | "7d" | "30d" | "custom";

const RANGE_OPTIONS: { key: RangeKey; labelKey: string }[] = [
  { key: "today", labelKey: "profile.range.today" },
  { key: "7d", labelKey: "profile.range.7d" },
  { key: "30d", labelKey: "profile.range.30d" },
];

const HEAT_OPTIONS: { key: HeatMode; labelKey: string }[] = [
  { key: "daily", labelKey: "profile.heat.daily" },
  { key: "weekly", labelKey: "profile.heat.weekly" },
  { key: "cumulative", labelKey: "profile.heat.cumulative" },
];

const WEEKDAY_ROWS: (number | null)[] = [null, 1, null, 3, null, 5, null];
const GRANTS_PAGE_SIZE = 100;
const VALUE_PLACEHOLDER = "—";

function formatTokens(value: number | null | undefined, language?: "zh" | "en"): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return VALUE_PLACEHOLDER;
  return formatNumber(value, language);
}

function formatTaskDuration(
  seconds: number | null | undefined,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return VALUE_PLACEHOLDER;
  }
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return t("profile.duration.minutes", { minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest
    ? t("profile.duration.hours_minutes", { hours, minutes: rest })
    : t("profile.duration.hours", { hours });
}

const AVATAR_SOURCE_LIMIT = 5 * 1024 * 1024;
const AVATAR_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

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
  activeDays: number;
  peak: number;
}

function buildHeatmap(
  activity: UsageActivity | undefined,
  mode: HeatMode,
  t: (key: string, vars?: Record<string, string | number>) => string,
  language: "zh" | "en",
): Heatmap {
  if (!activity || !activity.days.length) {
    return { weeks: [], activeDays: 0, peak: 0 };
  }
  const totals = new Map<string, number>();
  let activeDays = 0;
  for (const day of activity.days) {
    totals.set(day.date, day.tokens);
    if (day.tokens > 0) activeDays += 1;
  }

  const rangeStart = parseIsoDate(activity.start);
  const rangeEnd = parseIsoDate(activity.end);
  const gridStart = new Date(rangeStart);
  gridStart.setUTCDate(gridStart.getUTCDate() - gridStart.getUTCDay());

  interface RawWeek {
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
    rawWeeks.push({ days, weekTotal });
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
              ? t("profile.heat.week", { tokens: formatTokens(week.weekTotal, language) })
              : t("profile.heat.week_none"),
        };
      }
      if (mode === "cumulative") {
        const value = cumulativeValues[weekIndex][dayIndex];
        return {
          key: `${weekIndex}-${dayIndex}`,
          blank: false,
          level: heatLevel(value, cumulativeMax),
          title: day.date,
          detail: t("profile.heat.cumulative_tip", { tokens: formatTokens(value, language) }),
        };
      }
      return {
        key: `${weekIndex}-${dayIndex}`,
        blank: false,
        level: heatLevel(day.tokens, dailyMax),
        title: day.date,
        detail:
          day.tokens > 0
            ? `${formatTokens(day.tokens, language)} Tokens`
            : t("profile.heat.none"),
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
      week.label = t("profile.heat.month", { month: month + 1 });
      lastMonth = month;
    }
  });

  return { weeks, activeDays, peak: dailyMax };
}

export default function ProfilePage() {
  const toast = useToast();
  const { user, logout, updateProfile } = useAuth();
  const { health } = useHealth();
  const { overview: accountOverview, language, t, openMembership, openMessages } = useAccount();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [heatMode, setHeatMode] = useState<HeatMode>("daily");
  const [detailTab, setDetailTab] = useState<"usage" | "grants">("usage");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [range, setRange] = useState<RangeKey>("7d");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [exporting, setExporting] = useState(false);
  const [heatActiveKey, setHeatActiveKey] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameBusy, setNameBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [heatTip, setHeatTip] = useState<{
    x: number;
    y: number;
    title: string;
    detail: string;
  } | null>(null);

  const customRangeInvalid =
    range === "custom" &&
    Boolean(customStart) &&
    Boolean(customEnd) &&
    customStart > customEnd;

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
    enabled: !customRangeInvalid,
  });
  const grants = useInfiniteQuery({
    queryKey: ["points", "grants", user?.id ?? ""],
    queryFn: ({ pageParam }) => api.points.grants(GRANTS_PAGE_SIZE, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, page) => sum + page.items.length, 0);
      if (!lastPage.items.length || loaded >= lastPage.total) return undefined;
      return loaded;
    },
    enabled: Boolean(user),
    refetchInterval: 20000,
  });

  const heatmap = useMemo(
    () => buildHeatmap(activity.data, heatMode, t, language),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activity.data, heatMode, language],
  );
  const firstHeatKey = useMemo(() => {
    for (const week of heatmap.weeks) {
      for (const cell of week.cells) {
        if (!cell.blank) return cell.key;
      }
    }
    return null;
  }, [heatmap]);
  const resolvedHeatKey =
    heatActiveKey && heatmap.weeks.some((week) =>
      week.cells.some((cell) => cell.key === heatActiveKey && !cell.blank),
    )
      ? heatActiveKey
      : firstHeatKey;

  const summaryData = summary.data;
  const callDays = summaryData?.call_days ?? [];
  const maxCalls = Math.max(1, ...callDays.map((day) => day.calls));
  const avgTokens =
    summaryData && summaryData.calls > 0
      ? Math.round(summaryData.total_tokens / summaryData.calls)
      : null;
  const stats = [
    {
      label: t("profile.stats.total_tokens"),
      value: formatTokens(summaryData?.total_tokens, language),
      hint: summaryData
        ? t("profile.stats.total_hint", {
            input: formatTokens(summaryData.tokens_in, language),
            output: formatTokens(summaryData.tokens_out, language),
          })
        : t("profile.stats.total_hint_empty"),
    },
    {
      label: t("profile.stats.peak"),
      value: formatTokens(summaryData?.peak_day_tokens, language),
      hint: summaryData?.peak_day
        ? t("profile.stats.peak_hint", { date: summaryData.peak_day })
        : t("profile.stats.peak_empty"),
    },
    {
      label: t("profile.stats.longest"),
      value: formatTaskDuration(summaryData?.longest_task_seconds, t),
      hint: t("profile.stats.longest_hint"),
    },
    {
      label: t("profile.stats.favorite"),
      value: summaryData?.favorite_model || VALUE_PLACEHOLDER,
      hint: summaryData
        ? summaryData.favorite_model
          ? t("profile.stats.favorite_hint", {
              count: formatNumber(summaryData.favorite_model_calls ?? 0, language),
            })
          : t("profile.stats.favorite_empty")
        : t("profile.stats.favorite_hint_generic"),
    },
    {
      label: t("profile.stats.streak"),
      value: summaryData
        ? t("profile.stats.streak_value", { count: summaryData.current_streak_days })
        : VALUE_PLACEHOLDER,
      hint: t("profile.stats.streak_hint"),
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

  async function handleExport(reconcile = false) {
    if (customRangeInvalid) return;
    setExporting(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const params = {
        range,
        start: range === "custom" ? customStart : undefined,
        end: range === "custom" ? customEnd : undefined,
      };
      await downloadWithAuth(
        reconcile ? api.usage.reconcileExportUrl(params) : api.usage.exportUrl(params),
        `${reconcile ? "token-usage-reconcile" : "token-usage"}-${stamp}.csv`,
      );
    } catch (error) {
      toast.push((error as Error).message || t("profile.toast.export_failed"), "error");
    } finally {
      setExporting(false);
    }
  }

  function handleLogout() {
    queryClient.clear();
    logout();
    navigate("/login", { replace: true });
  }

  function grantReasonLabel(grant: { reason: string; note: string }): string {
    if (grant.reason === "signup_bonus") return t("profile.grant_reason.signup_bonus");
    if (grant.reason === "checkin") return t("profile.grant_reason.checkin");
    if (grant.reason === "login_bonus") return t("profile.grant_reason.login_bonus");
    if (grant.reason === "legacy_balance") return t("profile.grant_reason.legacy_balance");
    return grant.note || grant.reason;
  }

  function grantStatusLabel(status: string): string {
    if (status === "active") return t("profile.grants.status_active");
    if (status === "expired") return t("profile.grants.status_expired");
    return t("profile.grants.status_used");
  }

  function handleAvatarChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !user || avatarBusy) return;
    if (!AVATAR_MIME_TYPES.includes(file.type)) {
      toast.push(t("profile.toast.avatar_type"), "error");
      return;
    }
    if (file.size > AVATAR_SOURCE_LIMIT) {
      toast.push(t("profile.toast.avatar_size"), "error");
      return;
    }
    setCropFile(file);
  }

  async function handleCropConfirm(dataUrl: string) {
    if (avatarBusy) return;
    setAvatarBusy(true);
    try {
      await updateProfile({ avatar: dataUrl });
      toast.push(t("profile.toast.avatar_updated"), "success");
      setCropFile(null);
    } catch (error) {
      toast.push((error as Error).message || t("profile.toast.avatar_failed"), "error");
    } finally {
      setAvatarBusy(false);
    }
  }

  async function handleAvatarReset() {
    if (!user || avatarBusy) return;
    setAvatarBusy(true);
    try {
      await updateProfile({ avatar: "" });
      toast.push(t("profile.toast.avatar_reset"), "success");
    } catch (error) {
      toast.push((error as Error).message || t("profile.toast.avatar_failed"), "error");
    } finally {
      setAvatarBusy(false);
    }
  }

  function startEditName() {
    setNameDraft(user?.name || "");
    setEditingName(true);
  }

  function cancelEditName() {
    setEditingName(false);
    setNameDraft("");
  }

  async function saveName() {
    if (!user || nameBusy) return;
    const next = nameDraft.trim();
    if (!next) {
      toast.push(t("profile.toast.name_empty"), "info");
      return;
    }
    if (next.length > 60) {
      toast.push(t("profile.toast.name_long"), "info");
      return;
    }
    if (next === (user.name || "")) {
      setEditingName(false);
      return;
    }
    setNameBusy(true);
    try {
      await updateProfile({ name: next });
      toast.push(t("profile.toast.name_updated"), "success");
      setEditingName(false);
    } catch (error) {
      toast.push((error as Error).message || t("profile.toast.name_failed"), "error");
    } finally {
      setNameBusy(false);
    }
  }

  const displayName = user?.name || user?.email?.split("@")[0] || t("profile.default_name");
  const sandbox = health?.sandbox;
  const sandboxLabel = sandbox
    ? sandbox.mode === "docker"
      ? t("profile.status.docker")
      : sandbox.docker
        ? t("profile.status.local")
        : t("profile.status.disconnected")
    : t("profile.status.checking");

  const usageGroups = useMemo(() => {
    const grouped = new Map<string, UsageRecord[]>();
    for (const item of records.data?.items ?? []) {
      const key = item.scan_id || item.project_id || "__unassigned__";
      const list = grouped.get(key);
      if (list) list.push(item);
      else grouped.set(key, [item]);
    }
    return Array.from(grouped.entries()).map(([key, items]) => {
      const modelCounts = new Map<string, number>();
      let personalTokens = 0;
      let builtinPoints = 0;
      let hasPersonal = false;
      let hasBuiltin = false;
      for (const item of items) {
        if (item.model) modelCounts.set(item.model, (modelCounts.get(item.model) || 0) + 1);
        if (item.source === "builtin") {
          hasBuiltin = true;
          builtinPoints += item.points_cost || 0;
        } else {
          hasPersonal = true;
          personalTokens += item.tokens_total || 0;
        }
      }
      let topModel = "";
      let topCount = 0;
      for (const [model, count] of modelCounts.entries()) {
        if (count > topCount || (count === topCount && model < topModel)) {
          topModel = model;
          topCount = count;
        }
      }
      return {
        key,
        items,
        question: items[0]?.objective || "",
        projectName: items[0]?.project_name || "",
        topModel,
        personalTokens,
        builtinPoints,
        hasPersonal,
        hasBuiltin,
      };
    });
  }, [records.data]);

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const grantItems = useMemo(() => {
    if (!grants.data) return [];
    const seen = new Set<string>();
    const items = [];
    for (const page of grants.data.pages) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
    }
    return items;
  }, [grants.data]);

  const grantsTotal = grants.data?.pages[0]?.total ?? 0;

  const showHeatTip = (element: HTMLElement, cell: HeatCell) => {
    const rect = element.getBoundingClientRect();
    setHeatTip({
      x: Math.min(Math.max(rect.left + rect.width / 2, 96), window.innerWidth - 96),
      y: rect.top - 8,
      title: cell.title,
      detail: cell.detail,
    });
  };

  const handleHeatKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    weekIndex: number,
    dayIndex: number,
  ) => {
    if (event.key === "Escape") {
      setHeatTip(null);
      return;
    }
    let deltaWeek = 0;
    let deltaDay = 0;
    if (event.key === "ArrowLeft") deltaWeek = -1;
    else if (event.key === "ArrowRight") deltaWeek = 1;
    else if (event.key === "ArrowUp") deltaDay = -1;
    else if (event.key === "ArrowDown") deltaDay = 1;
    else return;
    event.preventDefault();
    let nextWeek = weekIndex + deltaWeek;
    let nextDay = dayIndex + deltaDay;
    while (
      nextWeek >= 0 &&
      nextWeek < heatmap.weeks.length &&
      nextDay >= 0 &&
      nextDay < 7
    ) {
      const candidate = heatmap.weeks[nextWeek]?.cells[nextDay];
      if (candidate && !candidate.blank) {
        const selector = `[data-heat-col="${nextWeek}"][data-heat-row="${nextDay}"]`;
        event.currentTarget
          .closest(".hm-grid")
          ?.querySelector<HTMLButtonElement>(selector)
          ?.focus();
        return;
      }
      nextWeek += deltaWeek;
      nextDay += deltaDay;
    }
  };

  const renderLoadMore = (options: {
    hasNextPage: boolean;
    fetching: boolean;
    onLoadMore: () => void;
    error: unknown;
    isNextError: boolean;
    isRefreshError: boolean;
    onRetryRefresh: () => void;
    fallbackError: string;
  }) => (
    <>
      {options.isNextError ? (
        <div className="pp-empty pp-inline-error" role="alert">
          <span>{(options.error as Error)?.message || options.fallbackError}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={options.onLoadMore}>
            {t("common.retry")}
          </button>
        </div>
      ) : options.isRefreshError ? (
        <div className="pp-empty pp-inline-error" role="alert">
          <span>{t("profile.refresh_failed_keep")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={options.onRetryRefresh}>
            {t("common.retry")}
          </button>
        </div>
      ) : null}
      {options.hasNextPage ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm pp-more"
          disabled={options.fetching}
          onClick={options.onLoadMore}
        >
          {options.fetching ? t("common.loading") : t("profile.ledger_more")}
        </button>
      ) : null}
    </>
  );

  const renderGrantsContent = () => {
    if (grants.isPending) {
      return <div className="pp-empty"><span className="spinner" /> {t("profile.grants_loading")}</div>;
    }
    if (grants.isError && !grants.data) {
      return (
        <div className="pp-empty">
          <span>{(grants.error as Error)?.message || t("profile.grants_load_failed")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void grants.refetch()}>
            {t("common.retry")}
          </button>
        </div>
      );
    }
    if (!grantItems.length) {
      return <div className="pp-empty">{t("profile.grants_empty")}</div>;
    }
    return (
      <>
        <div className="pp-table-wrap">
          <table className="data-table pp-table pp-grants-table">
            <thead>
              <tr>
                <th>{t("profile.grants_method")}</th>
                <th>{t("profile.grants_status")}</th>
                <th>{t("profile.grants_granted_at")}</th>
                <th>{t("profile.grants_expires_at")}</th>
                <th className="pp-num">{t("profile.grants_amount")}</th>
              </tr>
            </thead>
            <tbody>
              {grantItems.map((grant) => {
                const partial = grant.status === "active" && grant.remaining > 0 && grant.remaining < grant.amount;
                return (
                  <tr key={grant.id}>
                    <td data-label={t("profile.grants_method")}>
                      <div className="pp-reason">
                        <span>{grantReasonLabel(grant)}</span>
                      </div>
                    </td>
                    <td data-label={t("profile.grants_status")}>
                      <span className={`pp-grant-status is-${grant.status}`}>
                        <i aria-hidden="true" />
                        {grantStatusLabel(grant.status)}
                      </span>
                    </td>
                    <td className="muted mono" data-label={t("profile.grants_granted_at")}>
                      {formatDateTime(grant.granted_at, language)}
                    </td>
                    <td className="muted mono" data-label={t("profile.grants_expires_at")}>
                      {grant.expires_at
                        ? formatDateTime(grant.expires_at, language)
                        : t("profile.grants.permanent")}
                    </td>
                    <td className="mono pp-num" data-label={t("profile.grants_amount")}>
                      <div className="pp-grant-amount">
                        <span>{grant.amount > 0 ? `+${formatNumber(grant.amount, language)}` : formatNumber(grant.amount, language)}</span>
                        {partial ? (
                          <span className="pp-grant-remaining">
                            {t("profile.grants.remaining", { amount: formatNumber(grant.remaining, language) })}
                          </span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {renderLoadMore({
          hasNextPage: Boolean(grants.hasNextPage),
          fetching: grants.isFetchingNextPage,
          onLoadMore: () => void grants.fetchNextPage(),
          error: grants.error,
          isNextError: grants.isFetchNextPageError,
          isRefreshError: grants.isError && !grants.isFetchNextPageError,
          onRetryRefresh: () => void grants.refetch(),
          fallbackError: t("profile.grants_load_failed"),
        })}
      </>
    );
  };

  const renderUsageDetailCard = () => (
    <div className="card usage-detail">
      <div className="usage-detail-head">
        <div className="segmented usage-detail-tabs" role="tablist" aria-label={t("profile.usage_title")}>
          {(["usage", "grants"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={detailTab === tab}
              className={detailTab === tab ? "active" : ""}
              onClick={() => setDetailTab(tab)}
            >
              {t(`profile.detail_tab.${tab}`)}
            </button>
          ))}
        </div>
        {detailTab === "usage" ? (
          <>
            <div className="segmented">
              {RANGE_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  className={range === option.key ? "active" : ""}
                  onClick={() => applyPreset(option.key)}
                >
                  {t(option.labelKey)}
                </button>
              ))}
            </div>
            <div className="usage-range">
              <input
                type="date"
                className="input usage-date"
                value={customStart}
                aria-label={t("profile.records.start_date")}
                onChange={(event) => handleDateChange("start", event.target.value)}
              />
              <span className="muted-2">{t("profile.records.to")}</span>
              <input
                type="date"
                className="input usage-date"
                value={customEnd}
                aria-label={t("profile.records.end_date")}
                onChange={(event) => handleDateChange("end", event.target.value)}
              />
              {range === "custom" ? (
                <button className="field-link" onClick={() => applyPreset("7d")}>
                  {t("profile.records.clear")}
                </button>
              ) : null}
              {customRangeInvalid ? (
                <span className="field-error usage-date-error" role="alert">
                  {t("profile.records.date_range_invalid")}
                </span>
              ) : null}
            </div>
          </>
        ) : null}
        <div className="usage-detail-actions">
          {detailTab === "usage" ? (
            <>
              <span className="usage-count">
                {records.data && !customRangeInvalid
                  ? t("profile.records.period_count", {
                      total: formatNumber(records.data.total, language),
                      shown: formatNumber(records.data.returned ?? records.data.items.length, language),
                      tokens: formatTokens(records.data.total_tokens, language),
                    })
                  : ""}
              </span>
              <button
                className="btn btn-sm"
                onClick={() => void handleExport(true)}
                disabled={exporting || customRangeInvalid}
                title={customRangeInvalid ? t("profile.records.date_range_invalid") : undefined}
              >
                {t("profile.records.export_reconcile")}
              </button>
              <button
                className="btn btn-sm"
                onClick={() => void handleExport(false)}
                disabled={exporting || customRangeInvalid}
                title={customRangeInvalid ? t("profile.records.date_range_invalid") : undefined}
              >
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
                {exporting ? t("profile.records.exporting") : t("profile.records.export")}
              </button>
            </>
          ) : (
            <span className="usage-count">
              {grants.data
                ? grants.hasNextPage
                  ? t("profile.grants_count_partial", {
                      shown: grantItems.length,
                      total: grantsTotal,
                    })
                  : t("profile.grants_count", { count: grantsTotal })
                : ""}
            </span>
          )}
        </div>
      </div>
      {detailTab === "usage" ? (
        customRangeInvalid ? (
          <div className="table-scroll">
            <div className="table-empty" role="alert">
              {t("profile.records.date_range_invalid")}
            </div>
          </div>
        ) : (
          <div className="table-scroll">
            {records.isError ? (
              <div className="table-empty">
                {(records.error as Error)?.message || t("profile.records.load_failed")}
              </div>
            ) : records.isLoading ? (
              <div className="table-empty">
                <span className="spinner" /> {t("profile.records.loading")}
              </div>
            ) : records.data && records.data.items.length ? (
              <>
              {records.data.has_more ? (
                <div className="usage-detail-note">
                  {t("profile.records.loaded_subtotal_hint", {
                    shown: formatNumber(records.data.returned ?? records.data.items.length, language),
                  })}
                </div>
              ) : null}
              <table className="data-table usage-table">
                <colgroup>
                  <col style={{ width: "162px" }} />
                  <col />
                  <col style={{ width: "150px" }} />
                  <col style={{ width: "110px" }} />
                  <col style={{ width: "100px" }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>{t("profile.records.time")}</th>
                    <th>{t("profile.records.project")}</th>
                    <th>{t("profile.records.model")}</th>
                    <th>{t("profile.records.tokens")}</th>
                    <th>{t("profile.records.points")}</th>
                  </tr>
                </thead>
                <tbody>
                  {usageGroups.map((group) => {
                    const expanded = expandedGroups.has(group.key);
                    const projectName = group.projectName || t("profile.records.project_unassigned");
                    const question = group.question || projectName;
                    return (
                      <Fragment key={group.key}>
                        <tr
                          className={`usage-group-row${expanded ? " open" : ""}`}
                          tabIndex={0}
                          aria-expanded={expanded}
                          onClick={() => toggleGroup(group.key)}
                          onKeyDown={(event) => {
                            if (event.target !== event.currentTarget) return;
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              toggleGroup(group.key);
                            }
                          }}
                        >
                          <td className="muted mono" data-label={t("profile.records.time")}>
                            {formatDateTime(group.items[0].created_at, language)}
                          </td>
                          <td data-label={t("profile.records.project")}>
                            <div className="usage-project-cell">
                            <button
                              type="button"
                              className="usage-group-toggle"
                              aria-expanded={expanded}
                              aria-label={
                                expanded
                                  ? t("profile.records.collapse_group")
                                  : t("profile.records.expand_group")
                              }
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleGroup(group.key);
                              }}
                            >
                              <svg
                                viewBox="0 0 24 24"
                                width="13"
                                height="13"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path d="m9 6 6 6-6 6" />
                              </svg>
                            </button>
                            <span className="usage-project-name cell-clip" title={question}>
                              {question}
                            </span>
                            <span className="usage-group-count">
                              {t("profile.records.group_count", {
                                count: formatNumber(group.items.length, language),
                              })}
                            </span>
                            </div>
                          </td>
                          <td data-label={t("profile.records.model")}>
                            <span className="cell-clip mono muted" title={group.topModel}>
                              {group.topModel || "—"}
                            </span>
                          </td>
                          <td data-label={t("profile.records.tokens")}>
                            <span className="mono usage-tokens">
                              {group.hasPersonal ? formatNumber(group.personalTokens, language) : "-"}
                            </span>
                          </td>
                          <td data-label={t("profile.records.points")}>
                            <span className="mono usage-tokens">
                              {group.hasBuiltin ? formatPointsAmount(group.builtinPoints, language) : "-"}
                            </span>
                          </td>
                        </tr>
                        {expanded
                          ? group.items.map((item) => {
                              const builtin = item.source === "builtin";
                              return (
                                <tr key={item.id} className="usage-child-row">
                                  <td className="muted mono" data-label={t("profile.records.time")}>
                                    <span>{formatDateTime(item.created_at, language)}</span>
                                    <span className="usage-child-note cell-clip" title={projectName}>
                                      {projectName}
                                    </span>
                                    {item.source_origin && item.source_origin !== "recorded" ? (
                                      <span className="usage-child-note">
                                        {t(
                                          item.source_origin === "inferred"
                                            ? "profile.records.source_inferred"
                                            : "profile.records.source_unknown",
                                        )}
                                      </span>
                                    ) : null}
                                  </td>
                                  <td data-label={t("profile.records.project")}>
                                    <span className="cell-clip muted" title={question}>
                                      {question}
                                    </span>
                                  </td>
                                  <td data-label={t("profile.records.model")}>
                                    <span className="cell-clip mono muted" title={item.model}>
                                      {item.model || "—"}
                                    </span>
                                  </td>
                                  <td data-label={t("profile.records.tokens")}>
                                    <span className="mono usage-tokens">
                                      {builtin ? "-" : formatNumber(item.tokens_total, language)}
                                    </span>
                                  </td>
                                  <td data-label={t("profile.records.points")}>
                                    <span className="mono usage-tokens">
                                      {builtin ? formatPointsAmount(item.points_cost || 0, language) : "-"}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })
                          : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
              </>
            ) : (
              <EmptyState
                title={t("profile.records.empty_title")}
                hint={t("profile.records.empty_hint")}
              />
            )}
          </div>
        )
      ) : (
        <div className="pp-grants usage-detail-pp">
          <div className="usage-detail-note">{t("profile.grants_expiry_hint")}</div>
          {renderGrantsContent()}
        </div>
      )}
    </div>
  );

  return (
    <div className="page usage-page page-fill">
      <PageHeader
        title={t("profile.page_title")}
        subtitle={t("profile.page_subtitle")}
      />

      <section className="card profile-card">
        <div className="profile-main">
          <div className="profile-avatar-edit">
            <button
              type="button"
              className="avatar-trigger"
              onClick={() => avatarInputRef.current?.click()}
              disabled={avatarBusy}
              title={t("profile.avatar_change")}
              aria-label={t("profile.avatar_change")}
            >
              <UserAvatar user={user} size="lg" />
              <span className="avatar-trigger-overlay" aria-hidden="true">
                {avatarBusy ? (
                  <span className="spinner" />
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 8.5h3l1.4-2h7.2L17 8.5h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1Z" />
                    <circle cx="12" cy="13.5" r="3.2" />
                  </svg>
                )}
              </span>
            </button>
            <input
              ref={avatarInputRef}
              className="avatar-file-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handleAvatarChange}
              tabIndex={-1}
              aria-hidden="true"
            />
          </div>
          <div className="profile-id">
            {editingName ? (
              <form
                className="profile-name-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveName();
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") cancelEditName();
                }}
              >
                <input
                  className="input profile-name-input"
                  value={nameDraft}
                  maxLength={60}
                  autoFocus
                  placeholder={t("profile.avatar_placeholder")}
                  aria-label={t("profile.name_aria")}
                  onChange={(event) => setNameDraft(event.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={nameBusy}>
                  {nameBusy ? t("profile.saving") : t("common.save")}
                </button>
                <button type="button" className="btn btn-sm" onClick={cancelEditName} disabled={nameBusy}>
                  {t("common.cancel")}
                </button>
              </form>
            ) : (
              <div className="profile-name-row">
                <strong title={displayName}>{displayName}</strong>
                <button
                  type="button"
                  className="profile-name-edit"
                  onClick={startEditName}
                  title={t("profile.edit_name")}
                  aria-label={t("profile.edit_name")}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" />
                    <path d="m13.8 6.7 3 3" />
                  </svg>
                </button>
                <span className="chip chip-success">{t("profile.logged_in")}</span>
                <span className={`am-tier am-tier--${accountOverview?.tier ?? "free"} profile-tier-pill`}>
                  {t(`tier.${accountOverview?.tier ?? "free"}`)}
                </span>
              </div>
            )}
            <span className="profile-email">{user?.email || "—"}</span>
            {user?.avatar ? (
              <button
                type="button"
                className="field-link profile-avatar-reset"
                onClick={() => void handleAvatarReset()}
                disabled={avatarBusy}
              >
                {t("profile.reset_avatar")}
              </button>
            ) : (
              <span className="profile-avatar-hint">{t("profile.avatar_hint")}</span>
            )}
          </div>
        </div>
        <div className="profile-meta">
          <div className="profile-meta-item">
            <span>{t("profile.meta.sandbox")}</span>
            <strong title={sandbox?.image}>{sandboxLabel}</strong>
          </div>
          <div
            className="profile-points-badge"
            aria-label={`${t("profile.meta.current_points")} ${formatNumber(accountOverview?.points.balance ?? 0, language)} ${t("menu.points")}`}
          >
            <span className="ppb-icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 2.9 19 7v10l-7 4.1L5 17V7l7-4.1Z" />
                <path d="m8.3 9.4 3.7-2.1 3.7 2.1v5.2L12 16.7l-3.7-2.1V9.4Z" fill="currentColor" fillOpacity=".18" />
                <path d="M12 7.3v9.4M8.3 9.4l7.4 4.2M15.7 9.4l-7.4 4.2" opacity=".5" />
              </svg>
            </span>
            <span className="ppb-body">
              <span className="ppb-label">{t("profile.meta.current_points")}</span>
              <span className="ppb-value">
                <strong>
                  <CountUp to={accountOverview?.points.balance ?? 0} duration={0.9} />
                </strong>
                <em>{t("menu.points")}</em>
              </span>
            </span>
            <span className="ppb-sheen" aria-hidden="true" />
          </div>
        </div>
        <button type="button" className="btn btn-danger" onClick={handleLogout}>
          {t("profile.meta_logout")}
        </button>
      </section>

      <section className="card profile-points" aria-labelledby="profile-detail-title">
        <div className="pp-head">
          <div className="pp-head-text">
            <div className="pp-title-row">
              <h2 className="pp-title" id="profile-detail-title">
                {t("profile.usage_title")}
              </h2>
              <span className="pp-mode-chip">{t("profile.mode_unified")}</span>
            </div>
            <p className="pp-desc">{t("profile.usage_desc")}</p>
          </div>
          <div className="pp-head-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => openMessages("feedback")}>
              {t("notifications.tab_feedback")}
            </button>
            <button type="button" className="btn btn-sm pp-upgrade-btn" onClick={openMembership}>
              <span>{t("menu.upgrade")}</span>
              <span className={`am-tier am-tier--sm am-tier--${accountOverview?.tier ?? "free"}`}>
                {t(`tier.${accountOverview?.tier ?? "free"}`)}
              </span>
            </button>
          </div>
        </div>

        <div className="usage-hub-body">
      {summary.isError ? (
        <div className="hint-box usage-summary-error" role="alert">
          <span>
            {summaryData
              ? t("profile.stats.refresh_failed")
              : t("profile.stats.load_failed")}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={summary.isFetching}
            onClick={() => void summary.refetch()}
          >
            {summary.isFetching ? t("common.loading") : t("common.retry")}
          </button>
        </div>
      ) : null}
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
            <span className="usage-kicker">TOKEN ACTIVITY</span>
            <h2 className="card-title">{t("profile.activity.title")}</h2>
          </div>
          <div className="segmented">
            {HEAT_OPTIONS.map((option) => (
              <button
                key={option.key}
                className={heatMode === option.key ? "active" : ""}
                onClick={() => setHeatMode(option.key)}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {activity.isPending ? (
          <div className="hm-skeleton">
            <span className="spinner" />
            <span className="muted">{t("profile.activity.loading")}</span>
          </div>
        ) : activity.isError && !activity.data ? (
          <div className="hint-box usage-summary-error" role="alert">
            <span>{(activity.error as Error)?.message || t("profile.activity.load_failed")}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={activity.isFetching}
              onClick={() => void activity.refetch()}
            >
              {activity.isFetching ? t("common.loading") : t("common.retry")}
            </button>
          </div>
        ) : heatmap.weeks.length ? (
          <>
            {activity.isError ? (
              <div className="hint-box usage-summary-error" role="alert">
                <span>{t("profile.activity.refresh_failed")}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={activity.isFetching}
                  onClick={() => void activity.refetch()}
                >
                  {activity.isFetching ? t("common.loading") : t("common.retry")}
                </button>
              </div>
            ) : null}
            <div className="hm-scroll">
              <div className="hm-wrap">
                <div className="hm-days">
                  {WEEKDAY_ROWS.map((label, index) => (
                    <span key={index}>{label === null ? "" : t(`profile.weekday.${label}`)}</span>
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
                  <div className="hm-grid" role="group" aria-label={t("profile.activity.title")}>
                    {heatmap.weeks.map((week, weekIndex) =>
                      week.cells.map((cell, cellIndex) =>
                        cell.blank ? (
                          <span className="hm-cell blank" key={cell.key} />
                        ) : (
                          <button
                            type="button"
                            className={`hm-cell hm-cell--action l${cell.level}`}
                            key={cell.key}
                            data-heat-col={weekIndex}
                            data-heat-row={cellIndex}
                            tabIndex={cell.key === resolvedHeatKey ? 0 : -1}
                            aria-label={`${cell.title} ${cell.detail}`}
                            style={{ animationDelay: `${(weekIndex * 7 + cellIndex) * 1.5}ms` }}
                            onFocus={(event) => {
                              setHeatActiveKey(cell.key);
                              showHeatTip(event.currentTarget, cell);
                            }}
                            onBlur={() => setHeatTip(null)}
                            onMouseEnter={(event) => showHeatTip(event.currentTarget, cell)}
                            onMouseLeave={() => setHeatTip(null)}
                            onClick={(event) => {
                              setHeatActiveKey(cell.key);
                              showHeatTip(event.currentTarget, cell);
                            }}
                            onKeyDown={(event) => handleHeatKeyDown(event, weekIndex, cellIndex)}
                          />
                        ),
                      ),
                    )}
                  </div>
                </div>
              </div>
            </div>
            <div className="hm-footer">
              <span className="hm-swipe-hint">{t("profile.activity.swipe_hint")}</span>
              <div className="hm-legend">
                <span>{t("profile.activity.less")}</span>
                {[0, 1, 2, 3, 4].map((level) => (
                  <span className={`hm-cell l${level}`} key={level} />
                ))}
                <span>{t("profile.activity.more")}</span>
              </div>
              <div className="hm-meta">
                <span>
                  {t("profile.activity.active_days", { days: heatmap.activeDays })}
                </span>
                <span>
                  {t("profile.activity.peak_day", { peak: formatTokens(heatmap.peak, language) })}
                </span>
              </div>
            </div>
          </>
        ) : (
          <EmptyState
            title={t("profile.activity.empty_title")}
            hint={t("profile.activity.empty_hint")}
          />
        )}
        </div>

        <div className="card usage-calls">
          <div className="usage-calls-head">
            <div>
              <span className="usage-kicker">MODEL CALLS</span>
              <h2 className="card-title">{t("profile.calls.title")}</h2>
            </div>
            <span className="usage-calls-badge">
              {summaryData ? t("profile.calls.last7", { count: summaryData.calls_7d }) : "—"}
            </span>
          </div>

          <div className="usage-calls-hero">
            <strong>{summaryData ? formatNumber(summaryData.calls, language) : VALUE_PLACEHOLDER}</strong>
            <span>{t("profile.calls.unit")}</span>
          </div>

          <div className="usage-calls-body">
            <div className="usage-calls-chart">
              {summaryData ? (
                callDays.map((day) => {
                  const pct =
                    maxCalls > 0
                      ? Math.max(
                          (day.calls / maxCalls) * 100,
                          day.calls > 0 ? 12 : 3,
                        )
                      : 3;
                  return (
                    <div
                      className="usage-calls-col"
                      key={day.date}
                      title={t("profile.calls.day_title", { date: day.date, count: day.calls })}
                    >
                      <div className="usage-calls-track">
                        <span className="usage-calls-bar" style={{ height: `${pct}%` }} />
                      </div>
                      <span className="usage-calls-day">
                        {t(`profile.weekday.${parseIsoDate(day.date).getUTCDay()}`)}
                      </span>
                    </div>
                  );
                })
              ) : (
                <span className="muted usage-calls-placeholder">{VALUE_PLACEHOLDER}</span>
              )}
            </div>

            <div className="usage-calls-split">
              <div className="usage-calls-item">
                <span className="usage-calls-dot scan" />
                <span>{t("profile.calls.scan")}</span>
                <strong>
                  {summaryData ? formatNumber(summaryData.scan_calls, language) : VALUE_PLACEHOLDER}
                </strong>
              </div>
              <div className="usage-calls-item">
                <span className="usage-calls-dot patch" />
                <span>{t("profile.calls.patch")}</span>
                <strong>
                  {summaryData ? formatNumber(summaryData.patch_calls, language) : VALUE_PLACEHOLDER}
                </strong>
              </div>
            </div>
          </div>

          <div className="usage-calls-foot">
            {t("profile.calls.avg", {
              avg: avgTokens === null ? VALUE_PLACEHOLDER : formatNumber(avgTokens, language),
            })}
          </div>
        </div>
      </div>

      {renderUsageDetailCard()}
        </div>
      </section>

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

      {cropFile ? (
        <AvatarCropperDialog
          file={cropFile}
          busy={avatarBusy}
          onCancel={() => {
            if (!avatarBusy) setCropFile(null);
          }}
          onConfirm={handleCropConfirm}
        />
      ) : null}
    </div>
  );
}
