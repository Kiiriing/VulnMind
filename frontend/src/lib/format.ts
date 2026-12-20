import type { FindingStatus, Language, ScanStatus, Severity } from "../api/types";
import { getRuntimeLanguage, translate } from "./i18n";

export const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/** 状态与等级标签：跟随当前界面语言，切换语言后随组件重渲染更新。 */
export function severityLabel(severity: Severity | string): string {
  const key = `severity.${severity}`;
  const label = translate(key);
  return label === key ? severity : label;
}

export function scanStatusLabel(status: ScanStatus | string): string {
  const key = `scan.status.${status}`;
  const label = translate(key);
  return label === key ? status : label;
}

export function findingStatusLabel(status: FindingStatus | string): string {
  const key = `finding.status.${status}`;
  const label = translate(key);
  return label === key ? status : label;
}

export function patchStatusLabel(status: string): string {
  const key = `patch.status.${status}`;
  const label = translate(key);
  return label === key ? status : label;
}

export function verificationLabel(state: string): string {
  const key = `verify.state.${state}`;
  const label = translate(key);
  return label === key ? state : label;
}

export function formatPointsMultiplier(rate: number | string | null | undefined): string {
  const value = Number(rate);
  if (!Number.isFinite(value)) return "0";
  return String(Number((value / 10).toFixed(3)));
}

export function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const normalised = /Z$|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value}Z`;
  const date = new Date(normalised);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(value: string | null | undefined, language?: Language): string {
  const date = parseDate(value);
  if (!date) return language ? "—" : "-";
  if (language) {
    return new Intl.DateTimeFormat(language === "en" ? "en-US" : "zh-CN", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }
  const pad = (input: number) => String(input).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function relativeTime(value: string | null | undefined): string {
  const date = parseDate(value);
  if (!date) return "-";
  const delta = Date.now() - date.getTime();
  const minutes = Math.round(delta / 60000);
  if (minutes < 1) return translate("time.just_now");
  if (minutes < 60) return translate("time.minutes_ago", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return translate("time.hours_ago", { count: hours });
  const days = Math.round(hours / 24);
  if (days < 30) return translate("time.days_ago", { count: days });
  return formatDateTime(value, getRuntimeLanguage());
}

export function formatNumber(value: number, language?: Language): string {
  const lang = language ?? getRuntimeLanguage();
  return new Intl.NumberFormat(lang === "en" ? "en-US" : "zh-CN").format(value);
}

export function formatBytes(value: number | null | undefined): string {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (!ms) return "0 ms";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function shortId(value: string): string {
  return value.slice(0, 8);
}

export function truncate(value: string, max = 120): string {
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max)}…` : value;
}
