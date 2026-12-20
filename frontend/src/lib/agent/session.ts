import { translate } from "../i18n";
import { DICTIONARY } from "../i18n-dictionary";

type MessageKind = "auth" | "error" | "done" | "cancelled";

export type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  kind?: MessageKind;
  scanId?: string;
  findingCount?: number;
  summary?: string;
};

export type PendingAuth = {
  msgId: string;
  url: string;
  objective: string;
  sourceId?: string;
  sourceName?: string;
};

export type Attachment = {
  id: string;
  filename: string;
  file_count: number;
};

export type AgentSnapshot = {
  messages: Message[];
  activeScanId: string | null;
  attachment: Attachment | null;
  profileKey: string;
  cats: string[];
  maxSteps: number;
  input: string;
  pendingAuth: PendingAuth | null;
  authChecked: boolean;
};

type LiveAgentSnapshot = AgentSnapshot & {
  sessionId?: string;
};

const AGENT_STORAGE_KEY = "vh.agentSession.v1";
const AGENT_STORE_KEY = "vh.agentSessions.v1";
const AGENT_OWNER_KEY = "vh.agentOwner.v1";
export const AGENT_SESSIONS_EVENT = "vh:agent-sessions";
export const MAX_SNAPSHOT_MESSAGES = 100;
const MAX_SESSIONS = 10;
export const SESSION_NAME_MAX = 50;

export type AgentSession = {
  id: string;
  title: string;
  customTitle?: string | null;
  pinnedAt?: number | null;
  updatedAt: number;
  snapshot: AgentSnapshot;
};

export type AgentStore = {
  currentId: string;
  sessions: AgentSession[];
  revision?: number;
};

export type AgentMode = "web" | "source";

export const DEFAULT_WEB_CATS = ["recon", "web", "builtin"];
export const DEFAULT_WEB_STEPS = 12;

// 同一浏览器换号登录时隔离会话快照，避免上一个账号的对话泄漏给新账号。
export function prepareAgentOwner(userId: string | undefined) {
  if (!userId) return;
  try {
    const owner = window.sessionStorage.getItem(AGENT_OWNER_KEY);
    if (owner && owner !== userId) {
      window.sessionStorage.removeItem(AGENT_STORAGE_KEY);
      window.sessionStorage.removeItem(AGENT_STORE_KEY);
    }
    window.sessionStorage.setItem(AGENT_OWNER_KEY, userId);
  } catch {
    // 存储不可用时保持当前会话内存状态即可。
  }
}

function normalizeSnapshot(parsed: Partial<AgentSnapshot> | null | undefined): AgentSnapshot | null {
  if (!parsed || !Array.isArray(parsed.messages)) return null;
  return {
    messages: parsed.messages,
    activeScanId: typeof parsed.activeScanId === "string" ? parsed.activeScanId : null,
    attachment: parsed.attachment ?? null,
    profileKey: typeof parsed.profileKey === "string" ? parsed.profileKey : "auto",
    cats: Array.isArray(parsed.cats)
      ? parsed.cats.filter((item): item is string => typeof item === "string")
      : DEFAULT_WEB_CATS,
    maxSteps: typeof parsed.maxSteps === "number" ? parsed.maxSteps : DEFAULT_WEB_STEPS,
    input: typeof parsed.input === "string" ? parsed.input : "",
    pendingAuth: parsed.pendingAuth ?? null,
    authChecked: Boolean(parsed.authChecked),
  };
}

function hasSessionContent(snapshot: AgentSnapshot): boolean {
  const realMessages = snapshot.messages.filter((message) => !isLegacyPlaceholder(message));
  return realMessages.length > 0 || Boolean(snapshot.activeScanId) || Boolean(snapshot.pendingAuth);
}

function normalizePinnedAt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function normalizeUpdatedAt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function isKnownTime(timestamp: number): boolean {
  return Number.isFinite(timestamp) && timestamp > 0;
}

export function readAgentStore(): AgentStore | null {
  try {
    const raw = window.sessionStorage.getItem(AGENT_STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AgentStore> | null;
    if (!parsed || !Array.isArray(parsed.sessions)) return null;
    const seen = new Set<string>();
    const sessions: AgentSession[] = [];
    for (const rawItem of parsed.sessions) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as Partial<AgentSession>;
      if (typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
      const snapshot = normalizeSnapshot(item.snapshot);
      if (!snapshot || !hasSessionContent(snapshot)) continue;
      seen.add(item.id);
      const title =
        typeof item.title === "string" && item.title.trim()
          ? item.title
          : sessionTitle(snapshot.messages);
      const customTitle =
        typeof item.customTitle === "string" && item.customTitle.trim()
          ? item.customTitle
          : null;
      const updatedAt = normalizeUpdatedAt(item.updatedAt);
      sessions.push({
        id: item.id,
        title,
        customTitle,
        pinnedAt: normalizePinnedAt(item.pinnedAt),
        updatedAt,
        snapshot,
      });
    }
    if (!sessions.length) return null;
    // 显式空字符串代表当前没有选中的历史会话，不能替换为第一条记录。
    let currentId = "";
    if (typeof parsed.currentId === "string") {
      currentId = sessions.some((item) => item.id === parsed.currentId) ? parsed.currentId : "";
    } else {
      currentId = sessions[0]?.id ?? "";
    }
    const revision =
      typeof parsed.revision === "number" && Number.isFinite(parsed.revision) ? parsed.revision : 0;
    return { currentId, sessions, revision };
  } catch {
    return null;
  }
}

/** 原样写入完整历史对象，不在失败时静默截断；调用方根据返回值给出失败反馈。 */
function writeAgentStore(store: AgentStore): boolean {
  try {
    window.sessionStorage.setItem(AGENT_STORE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

export function commitAgentStore(store: AgentStore, options?: { silent?: boolean }): boolean {
  const next: AgentStore = { ...store, revision: (store.revision ?? 0) + 1 };
  if (!writeAgentStore(next)) return false;
  if (!options?.silent) notifyAgentSessions();
  return true;
}

function notifyAgentSessions() {
  window.dispatchEvent(new Event(AGENT_SESSIONS_EVENT));
}

export function readAgentSnapshot(): LiveAgentSnapshot | null {
  try {
    const raw = window.sessionStorage.getItem(AGENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LiveAgentSnapshot> | null;
    const snapshot = normalizeSnapshot(parsed);
    if (!parsed || !snapshot) return null;
    return {
      ...snapshot,
      sessionId: typeof parsed.sessionId === "string" && parsed.sessionId ? parsed.sessionId : undefined,
    };
  } catch {
    return null;
  }
}

export function writeAgentSnapshot(snapshot: AgentSnapshot, sessionId?: string): boolean {
  try {
    const payload: LiveAgentSnapshot = { ...snapshot, sessionId };
    window.sessionStorage.setItem(AGENT_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearAgentSnapshot() {
  try {
    window.sessionStorage.removeItem(AGENT_STORAGE_KEY);
  } catch {
    // 存储不可用时忽略。
  }
}

export function sessionTitle(messages: Message[]): string {
  const first = messages.find((item) => item.role === "user");
  const text = first?.text.replace(/\s+/g, " ").trim() ?? "";
  if (text) {
    const graphemes = splitGraphemes(text);
    return graphemes.length > 24 ? `${graphemes.slice(0, 24).join("")}…` : text;
  }
  if (messages.some((item) => item.scanId)) return translate("agent.session.scan_title");
  return translate("agent.session.new");
}

/** 自定义名称优先，其次保留的基础标题，最后回退到自动标题。 */
export function resolveSessionTitle(session: AgentSession): string {
  const custom = session.customTitle?.trim();
  if (custom) return custom;
  const title = session.title?.trim();
  if (title) return title;
  return sessionTitle(session.snapshot.messages);
}

export function sessionTime(timestamp: number): string {
  if (!isKnownTime(timestamp)) return translate("agent.session.time_unknown");
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return translate("agent.session.time_unknown");
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 旧版欢迎占位与空白会话提示不属于真实对话，渲染与空会话判定都要忽略。 */
export function isLegacyPlaceholder(message: Message): boolean {
  if (message.role !== "assistant" || message.kind || message.scanId) return false;
  const placeholders = new Set([
    DICTIONARY.zh["agent.welcome"],
    DICTIONARY.en["agent.welcome"],
    DICTIONARY.zh["agent.msg.new_session"],
    DICTIONARY.en["agent.msg.new_session"],
  ]);
  return placeholders.has(message.text);
}

/** 兼容旧快照：已停止消息在旧版本里没有 kind 字段，按固定文案识别。 */
export function isCancelledMessage(message: Message): boolean {
  if (message.role !== "assistant" || message.kind || !message.scanId) return false;
  return (
    message.text === DICTIONARY.zh["agent.cancelled"] || message.text === DICTIONARY.en["agent.cancelled"]
  );
}

export function isBlankSession(item: AgentSession): boolean {
  const realMessages = item.snapshot.messages.filter((message) => !isLegacyPlaceholder(message));
  return realMessages.length === 0 && !item.snapshot.activeScanId && !item.snapshot.pendingAuth;
}

export function isPinnedSession(item: AgentSession): boolean {
  return normalizePinnedAt(item.pinnedAt) !== null;
}

export function splitRecentSessions(sessions: AgentSession[]): {
  pinned: AgentSession[];
  normal: AgentSession[];
} {
  const pinned: AgentSession[] = [];
  const normal: AgentSession[] = [];
  for (const item of sessions) {
    if (isPinnedSession(item)) pinned.push(item);
    else normal.push(item);
  }
  pinned.sort(
    (left, right) =>
      (right.pinnedAt as number) - (left.pinnedAt as number) || left.id.localeCompare(right.id),
  );
  normal.sort((left, right) => {
    const leftKnown = isKnownTime(left.updatedAt);
    const rightKnown = isKnownTime(right.updatedAt);
    if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;
    if (leftKnown) return right.updatedAt - left.updatedAt || left.id.localeCompare(right.id);
    return left.id.localeCompare(right.id);
  });
  return { pinned, normal };
}

/** 仅在新有效对话进入列表时整理容量：优先保留置顶、当前与待处理记录。 */
export function pruneSessions(
  sessions: AgentSession[],
  protect: { currentId?: string | null; protectIds?: string[] } = {},
): AgentSession[] {
  if (sessions.length <= MAX_SESSIONS) return sessions;
  const keep = new Set<string>(protect.protectIds ?? []);
  if (protect.currentId) keep.add(protect.currentId);
  const evictable = sessions
    .map((session, index) => ({ session, index }))
    .filter(
      ({ session }) =>
        !isPinnedSession(session) &&
        !keep.has(session.id) &&
        !session.snapshot.pendingAuth,
    )
    .sort((left, right) => {
      const leftKnown = isKnownTime(left.session.updatedAt);
      const rightKnown = isKnownTime(right.session.updatedAt);
      if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;
      if (leftKnown) {
        return left.session.updatedAt - right.session.updatedAt || left.index - right.index;
      }
      return left.index - right.index;
    });
  const remove = new Set<string>();
  let remaining = sessions.length;
  for (const item of evictable) {
    if (remaining <= MAX_SESSIONS) break;
    remove.add(item.session.id);
    remaining -= 1;
  }
  if (!remove.size) return sessions;
  return sessions.filter((session) => !remove.has(session.id));
}

type SessionMutationResult = {
  ok: boolean;
  changed: boolean;
  missing?: boolean;
};

/** 从最新存储按 ID 合并单条记录，保留其他会话与未涉及的元数据。 */
function updateSessionInStore(
  id: string,
  updater: (session: AgentSession, store: AgentStore) => AgentSession,
): SessionMutationResult {
  const store = readAgentStore();
  if (!store) return { ok: false, changed: false, missing: true };
  const index = store.sessions.findIndex((item) => item.id === id);
  if (index < 0) return { ok: false, changed: false, missing: true };
  const current = store.sessions[index];
  const next = updater(current, store);
  if (next === current) return { ok: true, changed: false };
  const sessions = store.sessions.slice();
  sessions[index] = next;
  const saved = commitAgentStore({ ...store, sessions });
  if (!saved) return { ok: false, changed: false };
  return { ok: true, changed: true };
}

export function setSessionPinned(id: string, pinned: boolean): SessionMutationResult {
  return updateSessionInStore(id, (session, store) => {
    const currentlyPinned = isPinnedSession(session);
    if (currentlyPinned === pinned) return session;
    if (!pinned) return { ...session, pinnedAt: null };
    const maxPinned = store.sessions.reduce(
      (max, item) => (isPinnedSession(item) ? Math.max(max, item.pinnedAt as number) : max),
      0,
    );
    // 同一毫秒内连续置顶时保证后置顶的排在最上方。
    return { ...session, pinnedAt: Math.max(Date.now(), maxPinned + 1) };
  });
}

export function normalizeSessionName(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, " ").trim();
}

function splitGraphemes(value: string): string[] {
  if (!value) return [];
  try {
    const Segmenter = (
      Intl as unknown as {
        Segmenter?: new (
          locale?: string,
          options?: { granularity: "grapheme" },
        ) => { segment(input: string): Iterable<{ segment: string }> };
      }
    ).Segmenter;
    if (Segmenter) {
      const segmenter = new Segmenter(undefined, { granularity: "grapheme" });
      const result: string[] = [];
      for (const item of segmenter.segment(value)) result.push(item.segment);
      return result;
    }
  } catch {
    // 运行环境不支持字素分割时按码点分割。
  }
  return Array.from(value);
}

export function countGraphemes(value: string): number {
  return splitGraphemes(value).length;
}

export function renameSession(id: string, name: string): SessionMutationResult {
  return updateSessionInStore(id, (session) => {
    const normalized = normalizeSessionName(name);
    if (!normalized) return session;
    if (resolveSessionTitle(session) === normalized) return session;
    return { ...session, customTitle: normalized };
  });
}

type RemoveSessionResult = {
  ok: boolean;
  missing?: boolean;
  wasCurrent?: boolean;
};

/** 仅移除本标签页内的会话历史与关联实时快照，不触碰任何服务端资源。 */
export function removeSessionFromStore(id: string): RemoveSessionResult {
  const store = readAgentStore();
  if (!store || !store.sessions.some((item) => item.id === id)) {
    return { ok: false, missing: true };
  }
  const wasCurrent = store.currentId === id;
  const next: AgentStore = {
    currentId: wasCurrent ? "" : store.currentId,
    sessions: store.sessions.filter((item) => item.id !== id),
    revision: (store.revision ?? 0) + 1,
  };
  if (!writeAgentStore(next)) return { ok: false };
  const live = readAgentSnapshot();
  if (live && (live.sessionId === id || (!live.sessionId && wasCurrent))) {
    clearAgentSnapshot();
  }
  notifyAgentSessions();
  return { ok: true, wasCurrent };
}

type RemoveSessionsByScanResult = {
  ok: boolean;
  removedIds: string[];
};

/** 服务端任务删除后，同步移除绑定了该任务的本地历史对话，避免留下无法清理的孤立会话。 */
export function removeSessionsForScan(scanId: string): RemoveSessionsByScanResult {
  if (!scanId) return { ok: true, removedIds: [] };
  const store = readAgentStore();
  if (!store) return { ok: true, removedIds: [] };
  const matched = store.sessions.filter((session) => {
    if (session.snapshot.activeScanId === scanId) return true;
    if (session.snapshot.activeScanId) return false;
    // 兼容旧快照：当前任务指针缺失时，仅在对话只引用这一个任务的情况下移除。
    const referenced = new Set<string>();
    for (const message of session.snapshot.messages) {
      if (message.scanId) referenced.add(message.scanId);
    }
    return referenced.size === 1 && referenced.has(scanId);
  });
  if (!matched.length) return { ok: true, removedIds: [] };
  const removedIds = new Set(matched.map((session) => session.id));
  const wasCurrent = removedIds.has(store.currentId);
  const next: AgentStore = {
    currentId: wasCurrent ? "" : store.currentId,
    sessions: store.sessions.filter((session) => !removedIds.has(session.id)),
    revision: (store.revision ?? 0) + 1,
  };
  if (!writeAgentStore(next)) return { ok: false, removedIds: [] };
  const live = readAgentSnapshot();
  if (live && ((live.sessionId && removedIds.has(live.sessionId)) || (!live.sessionId && wasCurrent))) {
    clearAgentSnapshot();
  }
  notifyAgentSessions();
  return { ok: true, removedIds: Array.from(removedIds) };
}

/** 关联任务已被删除时清除会话里的失效任务指针，保留其余对话内容。 */
export function clearSessionActiveScan(id: string, scanId: string): SessionMutationResult {
  return updateSessionInStore(id, (session) => {
    if (session.snapshot.activeScanId !== scanId) return session;
    return { ...session, snapshot: { ...session.snapshot, activeScanId: null } };
  });
}

/** 只有新增消息或新的最终回复才推进活动时间，改名、置顶、配置变更与恢复不改变顺序。 */
export function messagesActivitySignature(messages: Message[]): string {
  const last = messages[messages.length - 1];
  if (!last) return "";
  return `${messages.length}:${last.id}:${last.role}:${last.kind ?? ""}`;
}

export function uid() {
  return Math.random().toString(36).slice(2, 10);
}
