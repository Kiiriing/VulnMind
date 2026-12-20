import type {
  Finding,
  PatchBrief,
  ScanDetail,
  ScanEvent,
  ScanStep,
} from "../../api/types";
import { isCancelledMessage, isLegacyPlaceholder, type Message } from "./session";
import { extractFileDiffSegment } from "../diff";

type UiLanguage = "zh" | "en";

export interface AgentProfile {
  key: string;
  name: string;
  tag?: string;
  vendor: string;
  desc: string;
  cats: string[];
  steps: number;
}

/* ------------------------------------------------------------------ time */

export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const normalised = /Z$|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value}Z`;
  const stamp = new Date(normalised).getTime();
  return Number.isNaN(stamp) ? null : stamp;
}

export function formatSeconds(seconds: number, language: UiLanguage): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (language === "en") {
    if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    if (minutes > 0) return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
    return `${rest}s`;
  }
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  if (minutes > 0) return rest > 0 ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
  return `${rest} 秒`;
}

/** 小于一分钟的阶段可保留一位小数，其余按整秒展示。 */
export function formatStageSeconds(seconds: number, language: UiLanguage): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) {
    const rounded = Math.round(seconds * 10) / 10;
    if (language === "en") {
      return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}s`;
    }
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} 秒`;
  }
  return formatSeconds(seconds, language);
}

export function scanDurationSeconds(
  scan: Pick<ScanDetail, "started_at" | "finished_at" | "created_at"> | undefined,
  now = Date.now(),
): number | null {
  if (!scan) return null;
  const start = parseTime(scan.started_at) ?? parseTime(scan.created_at);
  if (start === null) return null;
  const end = parseTime(scan.finished_at) ?? now;
  if (end < start) return null;
  return (end - start) / 1000;
}

export function isTerminalStatus(status: string | null | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/* ------------------------------------------------------------------ steps / events */

export function dedupeSteps(steps: ScanStep[] | undefined | null): ScanStep[] {
  const map = new Map<string, ScanStep>();
  for (const step of steps ?? []) {
    if (!step || !step.id) continue;
    map.set(step.id, step);
  }
  return Array.from(map.values()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

export function dedupeEvents(events: ScanEvent[] | undefined | null): ScanEvent[] {
  const map = new Map<string, ScanEvent>();
  for (const event of events ?? []) {
    if (!event || !event.id) continue;
    map.set(event.id, event);
  }
  return Array.from(map.values()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

type ToolStatus = "running" | "failed" | "completed" | "unknown";

export interface ToolRow {
  tool: string;
  label: string;
  calls: number;
  status: ToolStatus;
  failedCount: number;
}

export interface ToolStats {
  toolCount: number;
  callCount: number;
  commandCount: number;
  rows: ToolRow[];
}

const RUNNING_STATUS = new Set(["running", "pending", "queued", "in_progress"]);
const FAILED_STATUS = new Set([
  "failed",
  "error",
  "timeout",
  "unavailable",
  "invalid_arguments",
  "rejected",
]);
const DONE_STATUS = new Set(["completed", "done", "success", "succeeded"]);
const CANCELLED_STATUS = new Set(["cancelled", "canceled"]);
const INDETERMINATE_STATUS = new Set(["indeterminate", "inconclusive"]);

export type StepDisplayState =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "timeout"
  | "cancelled"
  | "unavailable"
  | "invalid_arguments"
  | "indeterminate"
  | "pending";

export function normalizeStepState(step: Pick<ScanStep, "status" | "exit_code">): StepDisplayState {
  const status = (step.status ?? "").trim().toLowerCase();
  if (status === "queued" || status === "pending" && step.exit_code === null) {
    if (status === "queued") return "queued";
  }
  if (status === "running" || status === "in_progress") return "running";
  if (CANCELLED_STATUS.has(status)) return "cancelled";
  if (INDETERMINATE_STATUS.has(status)) return "indeterminate";
  if (status === "invalid_arguments" || status === "rejected") return "invalid_arguments";
  if (status === "unavailable") return "unavailable";
  if (status === "timeout") return "timeout";
  if (status === "failed" || status === "error") return "failed";
  if (DONE_STATUS.has(status)) {
    return typeof step.exit_code === "number" && step.exit_code !== 0 ? "failed" : "completed";
  }
  if (typeof step.exit_code === "number" && step.exit_code !== 0) return "failed";
  return "pending";
}

export function buildToolStats(
  steps: ScanStep[] | undefined | null,
  labels: Record<string, string>,
): ToolStats {
  const unique = dedupeSteps(steps);
  const grouped = new Map<string, ScanStep[]>();
  let callCount = 0;
  let commandCount = 0;

  for (const step of unique) {
    if (step.command && step.command.trim()) commandCount += 1;
    const tool = (step.tool ?? "").trim();
    if (!tool) continue;
    callCount += 1;
    const list = grouped.get(tool) ?? [];
    list.push(step);
    grouped.set(tool, list);
  }

  const rows: ToolRow[] = Array.from(grouped.entries()).map(([tool, items]) => {
    let running = false;
    let failed = 0;
    let unknown = false;
    for (const item of items) {
      const status = (item.status ?? "").trim().toLowerCase();
      const state = normalizeStepState(item);
      if (state === "running" || state === "queued" || RUNNING_STATUS.has(status)) running = true;
      else if (state === "failed" || state === "timeout" || state === "unavailable" || state === "invalid_arguments")
        failed += 1;
      else if (state !== "completed") unknown = true;
    }
    const status: ToolStatus = running
      ? "running"
      : failed > 0
        ? "failed"
        : unknown
          ? "unknown"
          : "completed";
    return {
      tool,
      label: labels[tool] || tool,
      calls: items.length,
      status,
      failedCount: failed,
    };
  });

  rows.sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label));

  return {
    toolCount: rows.length,
    callCount,
    commandCount,
    rows,
  };
}

function countActivityRecords(detail: ScanDetail | undefined | null): number {
  if (!detail) return 0;
  const steps = dedupeSteps(detail.steps);
  const phaseEvents = dedupeEvents(detail.events).filter((event) => event.kind === "phase");
  return steps.length + phaseEvents.length;
}

/* ------------------------------------------------------------------ files / patches */

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function splitPath(value: string): { dir: string; name: string } {
  const normalised = normalizePath(value);
  const index = normalised.lastIndexOf("/");
  if (index < 0) return { dir: "", name: normalised };
  return { dir: `${normalised.slice(0, index)}/`, name: normalised.slice(index + 1) };
}

export type FileIconKind =
  | "ts"
  | "tsx"
  | "js"
  | "css"
  | "py"
  | "json"
  | "md"
  | "html"
  | "generic";

export function fileIconKind(path: string, language?: string): FileIconKind {
  const lower = path.toLowerCase();
  const languageKey = (language ?? "").toLowerCase();
  if (languageKey === "typescriptreact" || lower.endsWith(".tsx") || lower.endsWith(".jsx"))
    return "tsx";
  if (languageKey === "typescript" || lower.endsWith(".ts")) return "ts";
  if (languageKey === "javascript" || lower.endsWith(".js") || lower.endsWith(".mjs")) return "js";
  if (languageKey === "css" || languageKey === "scss" || lower.endsWith(".css") || lower.endsWith(".scss"))
    return "css";
  if (languageKey === "python" || lower.endsWith(".py")) return "py";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return "md";
  if (lower.endsWith(".html") || lower.endsWith(".vue") || lower.endsWith(".svelte")) return "html";
  return "generic";
}

export interface ChangeFile {
  path: string;
  dir: string;
  name: string;
  added: number | null;
  removed: number | null;
  language?: string;
  patchId: string;
  patchVersion: number;
}

export interface ChangeSummaryData {
  files: ChangeFile[];
  added: number | null;
  removed: number | null;
  ambiguous: boolean;
}

function readCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return value;
}

export function buildChangeSummary(
  findings: Finding[] | undefined | null,
  patches: PatchBrief[] | undefined | null,
): ChangeSummaryData {
  const findingIds = new Set((findings ?? []).map((item) => item.id));
  const related = (patches ?? []).filter((patch) => findingIds.has(patch.finding_id));

  // 每个问题只取最新有效版本（排除被丢弃和被取代的版本）。
  const latestByFinding = new Map<string, PatchBrief>();
  for (const patch of related) {
    if (patch.status === "discarded" || patch.status === "superseded") continue;
    const current = latestByFinding.get(patch.finding_id);
    if (!current || patch.version_no > current.version_no) latestByFinding.set(patch.finding_id, patch);
  }

  const files: ChangeFile[] = [];
  const seen = new Map<string, ChangeFile>();
  let ambiguous = false;

  for (const patch of latestByFinding.values()) {
    for (const raw of patch.files_changed ?? []) {
      const path = normalizePath(raw.path ?? "");
      if (!path) continue;
      if (seen.has(path)) {
        ambiguous = true;
        continue;
      }
      const { dir, name } = splitPath(path);
      const file: ChangeFile = {
        path,
        dir,
        name,
        added: readCount(raw.added),
        removed: readCount(raw.removed),
        language: raw.language,
        patchId: patch.id,
        patchVersion: patch.version_no,
      };
      seen.set(path, file);
      files.push(file);
    }
  }

  let added: number | null = 0;
  let removed: number | null = 0;
  for (const file of files) {
    if (added !== null) added = file.added === null ? null : added + file.added;
    if (removed !== null) removed = file.removed === null ? null : removed + file.removed;
  }
  if (ambiguous) {
    added = null;
    removed = null;
  }
  if (!files.length) {
    added = null;
    removed = null;
  }

  return { files, added, removed, ambiguous };
}

export interface FileDiffSegment {
  text: string;
  binary: boolean;
}

/** 按统一差异的文件边界拆分，只返回目标文件的片段；无法匹配或存在歧义时返回 null。 */
export function extractFileDiff(diffText: string, path: string): FileDiffSegment | null {
  return extractFileDiffSegment(diffText, path);
}

/* ------------------------------------------------------------------ context */

interface ContextInfo {
  percent: number | null;
  used: number | null;
  limit: number | null;
  compactions: number | null;
  taskTokens: number | null;
}

export function buildContextInfo(scan: ScanDetail | undefined | null): ContextInfo {
  let taskTokens: number | null = null;
  if (
    scan &&
    typeof scan.tokens_in === "number" &&
    Number.isFinite(scan.tokens_in) &&
    scan.tokens_in >= 0 &&
    typeof scan.tokens_out === "number" &&
    Number.isFinite(scan.tokens_out) &&
    scan.tokens_out >= 0
  ) {
    taskTokens = scan.tokens_in + scan.tokens_out;
  }
  // 当前展示接口尚未提供同一窗口快照与压缩事件，按缺失项降级，不虚构百分比。
  return {
    percent: null,
    used: null,
    limit: null,
    compactions: null,
    taskTokens,
  };
}

export function formatNumberCompact(value: number, language: UiLanguage): string {
  try {
    return new Intl.NumberFormat(language === "en" ? "en-US" : "zh-CN").format(value);
  } catch {
    return String(value);
  }
}

/* ------------------------------------------------------------------ turns */

export interface RenderTurn {
  id: string;
  user?: Message;
  assistants: Message[];
  scanId?: string;
}

export function visibleMessages(messages: Message[]): Message[] {
  return messages.filter((message) => !isLegacyPlaceholder(message));
}

/** 非终态消息：授权卡、普通说明、尚无终态的进度消息。 */
export function terminalMessage(turn: RenderTurn): Message | undefined {
  const reversed = [...turn.assistants].reverse();
  return reversed.find(
    (message) =>
      message.kind === "done" ||
      message.kind === "error" ||
      message.kind === "cancelled" ||
      isCancelledMessage(message),
  );
}

export function buildTurns(messages: Message[]): RenderTurn[] {
  const turns: RenderTurn[] = [];
  for (const message of visibleMessages(messages)) {
    if (message.role === "user") {
      turns.push({ id: message.id, user: message, assistants: [] });
      continue;
    }
    let current = turns[turns.length - 1];
    if (!current) {
      current = { id: `assistant-${message.id}`, assistants: [] };
      turns.push(current);
    }
    current.assistants.push(message);
  }
  for (const turn of turns) {
    const owner = [...turn.assistants, ...(turn.user ? [turn.user] : [])].find((message) => message.scanId);
    if (owner?.scanId) turn.scanId = owner.scanId;
  }
  return turns;
}

/** 活跃任务、待确认卡、错误待处理项不自动折叠。 */
export function isTurnCollapsible(
  turn: RenderTurn,
  activeScanId: string | null,
  activeRunning: boolean,
): boolean {
  if (turn.user && turn.scanId && turn.scanId === activeScanId && activeRunning) return false;
  for (const message of turn.assistants) {
    if (message.kind === "auth") return false;
    if (message.kind === "error" && !message.scanId) return false;
  }
  return true;
}

export function countTurnRecords(
  turns: RenderTurn[],
  lookup: (scanId: string) => ScanDetail | undefined,
): { messages: number; activities: number } {
  let messages = 0;
  let activities = 0;
  for (const turn of turns) {
    messages += (turn.user ? 1 : 0) + turn.assistants.length;
    if (turn.scanId) activities += countActivityRecords(lookup(turn.scanId));
  }
  return { messages, activities };
}
