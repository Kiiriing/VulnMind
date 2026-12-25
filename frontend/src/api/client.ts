import { handleDemoRequest } from "./demo";
import type {
  AccountBundle,
  AccountOverview,
  AccountPreferences,
  AnnouncementAdmin,
  AnnouncementItem,
  AuthResponse,
  CheckinResult,
  FeedbackAdminItem,
  FeedbackItem,
  Finding,
  FindingDetail,
  HealthInfo,
  NotificationSummary,
  PlatformModelAdmin,
  PointsGrantPage,
  PointsLedgerPage,
  Overview,
  PatchBrief,
  PatchDetail,
  PetEquipment,
  PetInteractionResult,
  PetPreferences,
  PetSnapshot,
  ProviderSettings,
  Scan,
  ScanDetail,
  ScanEvent,
  SourceDetail,
  SourceFileContent,
  SourceVersion,
  ToolInfo,
  UsageActivity,
  UsageRecords,
  UsageSummary,
  User,
  Verification,
} from "./types";

const TOKEN_KEY = "vulnhunter.token";
// 静态 UI 预览没有后端服务时，使用内置初始管理员完成本地登录验证。
const BUILTIN_ADMIN_EMAIL = "admin@vulnhunter.local";
const BUILTIN_ADMIN_PASSWORD = "admin12345";
const BUILTIN_PREVIEW_TOKEN = "builtin-admin-preview";
const PREVIEW_USER_KEY = "vulnhunter.preview-user";
const BUILTIN_ADMIN_USER: User = {
  id: "builtin-admin",
  email: BUILTIN_ADMIN_EMAIL,
  name: "管理员",
  avatar: "",
  tier: "pro",
  is_admin: true,
};

function savePreviewUser(user: User): void {
  try {
    localStorage.setItem(PREVIEW_USER_KEY, JSON.stringify(user));
  } catch {
    // 忽略本地存储不可用的情况
  }
}

function readPreviewUser(): User {
  try {
    const raw = localStorage.getItem(PREVIEW_USER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<User>;
      if (parsed && typeof parsed.email === "string" && typeof parsed.name === "string") {
        return { ...BUILTIN_ADMIN_USER, ...parsed, id: BUILTIN_ADMIN_USER.id };
      }
    }
  } catch {
    // 回退到默认管理员
  }
  return { ...BUILTIN_ADMIN_USER };
}

function verifyBuiltinAdmin(email: string, password: string): AuthResponse | null {
  if (email.trim().toLowerCase() !== BUILTIN_ADMIN_EMAIL || password !== BUILTIN_ADMIN_PASSWORD) {
    return null;
  }
  const user = { ...BUILTIN_ADMIN_USER };
  savePreviewUser(user);
  return { token: BUILTIN_PREVIEW_TOKEN, user };
}

function isStaticPreviewUnavailable(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 404 || err.status === 405 || err.status === 501)
  );
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(PREVIEW_USER_KEY);
}

function extractError(payload: unknown): { message: string; code?: string } {
  if (!payload) return { message: "" };
  if (typeof payload === "string") return { message: payload };
  if (Array.isArray(payload)) {
    return {
      message: payload
        .map((item) => {
          if (item && typeof item === "object" && "msg" in item) {
            return String((item as { msg: unknown }).msg);
          }
          return "";
        })
        .filter(Boolean)
        .join("; "),
    };
  }
  if (typeof payload === "object" && "detail" in payload) {
    return extractError((payload as { detail: unknown }).detail);
  }
  if (typeof payload === "object" && "message" in payload) {
    const record = payload as { message: unknown; code?: unknown };
    return {
      message: String(record.message),
      code: typeof record.code === "string" ? record.code : undefined,
    };
  }
  return { message: "" };
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  if (token === BUILTIN_PREVIEW_TOKEN) {
    const demo = handleDemoRequest(path, options);
    if (demo.hit) return demo.data as T;
  }
  const headers = new Headers(options.headers || {});
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401) {
    clearToken();
    // 仅在携带过期令牌时重新加载，让访客浏览不会因未登录请求陷入刷新循环。
    if (token && !path.includes("/auth/login")) {
      window.location.reload();
    }
  }
  if (!response.ok) {
    let detail: { message: string; code?: string } = { message: "" };
    try {
      detail = extractError(await response.json());
    } catch {
      detail = { message: response.statusText };
    }
    throw new ApiError(
      response.status,
      detail.message || `请求失败（${response.status}）`,
      detail.code,
    );
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) return (await response.json()) as T;
  return (await response.text()) as unknown as T;
}

export const api = {
  login: async (email: string, password: string) => {
    try {
      const raw = await request<AuthResponse>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      if (raw && typeof raw === "object" && typeof raw.token === "string") return raw;
    } catch (err) {
      if (!isStaticPreviewUnavailable(err)) throw err;
    }
    const preview = verifyBuiltinAdmin(email, password);
    if (preview) return preview;
    throw new ApiError(401, "邮箱或密码不正确");
  },
  register: async (email: string, name: string, password: string) => {
    try {
      const raw = await request<AuthResponse>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ email, name, password }),
      });
      if (raw && typeof raw === "object" && typeof raw.token === "string") return raw;
    } catch (err) {
      if (!isStaticPreviewUnavailable(err)) throw err;
    }
    const previewUser: User = {
      ...BUILTIN_ADMIN_USER,
      email: email.trim().toLowerCase() || BUILTIN_ADMIN_EMAIL,
      name: name.trim() || "体验用户",
    };
    savePreviewUser(previewUser);
    return { token: BUILTIN_PREVIEW_TOKEN, user: previewUser };
  },
  me: async () => {
    if (getToken() === BUILTIN_PREVIEW_TOKEN) return readPreviewUser();
    return request<User>("/api/auth/me");
  },
  updateProfile: async (payload: { name?: string; avatar?: string }) => {
    if (getToken() === BUILTIN_PREVIEW_TOKEN) {
      const updated = { ...readPreviewUser(), ...payload };
      savePreviewUser(updated);
      return updated;
    }
    return request<User>("/api/auth/me", { method: "PATCH", body: JSON.stringify(payload) });
  },
  health: () => request<HealthInfo>("/api/health"),
  overview: () => request<Overview>("/api/overview"),

  sources: {
    list: (projectId?: string) =>
      request<SourceVersion[]>(`/api/sources${projectId ? `?project_id=${projectId}` : ""}`),
    detail: (id: string) => request<SourceDetail>(`/api/sources/${id}`),
    remove: (id: string) => request<void>(`/api/sources/${id}`, { method: "DELETE" }),
    upload: (file: File, projectId?: string) => {
      const form = new FormData();
      form.append("file", file);
      if (projectId) form.append("project_id", projectId);
      return request<SourceDetail>("/api/sources", { method: "POST", body: form });
    },
    file: (id: string, path: string, start = 1, end = 600) =>
      request<SourceFileContent>(
        `/api/sources/${id}/file?path=${encodeURIComponent(path)}&start=${start}&end=${end}`,
      ),
  },

  scans: {
    list: (params: { project_id?: string; status?: string; limit?: number } = {}) => {
      const query = new URLSearchParams();
      if (params.project_id) query.set("project_id", params.project_id);
      if (params.status) query.set("status", params.status);
      query.set("limit", String(params.limit ?? 40));
      return request<Scan[]>(`/api/scans?${query.toString()}`);
    },
    create: (payload: Record<string, unknown>, idempotencyKey?: string) =>
      request<Scan>("/api/scans", {
        method: "POST",
        body: JSON.stringify(payload),
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
      }),
    get: (id: string) => request<ScanDetail>(`/api/scans/${id}`),
    remove: (id: string) => request<void>(`/api/scans/${id}`, { method: "DELETE" }),
    cancel: (id: string) => request<Scan>(`/api/scans/${id}/cancel`, { method: "POST" }),
    retry: (id: string) => request<Scan>(`/api/scans/${id}/retry`, { method: "POST" }),
  },

  findings: {
    list: (params: { scan_id?: string; status?: string; severity?: string; q?: string; limit?: number } = {}) => {
      const query = new URLSearchParams();
      if (params.scan_id) query.set("scan_id", params.scan_id);
      if (params.status) query.set("status", params.status);
      if (params.severity) query.set("severity", params.severity);
      if (params.q) query.set("q", params.q);
      query.set("limit", String(params.limit ?? 100));
      return request<Finding[]>(`/api/findings?${query.toString()}`);
    },
    get: (id: string) => request<FindingDetail>(`/api/findings/${id}`),
    defer: (id: string, note = "") =>
      request<Finding>(`/api/findings/${id}/defer`, { method: "POST", body: JSON.stringify({ note }) }),
    reopen: (id: string) => request<Finding>(`/api/findings/${id}/reopen`, { method: "POST" }),
    remove: (id: string) => request<void>(`/api/findings/${id}`, { method: "DELETE" }),
    associate: (id: string, payload: { source_version_id?: string; path?: string; line_start?: number }) =>
      request<{ path: string; line_start: number }[]>(`/api/findings/${id}/associate`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    patches: (id: string) => request<PatchBrief[]>(`/api/findings/${id}/patches`),
    generatePatch: (id: string, payload: { source_version_id?: string; instructions?: string } = {}) =>
      request<PatchDetail>(`/api/findings/${id}/patches`, { method: "POST", body: JSON.stringify(payload) }),
  },

  patches: {
    list: (status?: string) =>
      request<PatchBrief[]>(`/api/patches${status ? `?status=${status}` : ""}`),
    get: (id: string) => request<PatchDetail>(`/api/patches/${id}`),
    accept: (id: string, note = "") =>
      request<PatchDetail>(`/api/patches/${id}/accept`, { method: "POST", body: JSON.stringify({ note }) }),
    discard: (id: string, note = "") =>
      request<PatchDetail>(`/api/patches/${id}/discard`, { method: "POST", body: JSON.stringify({ note }) }),
    remove: (id: string) => request<void>(`/api/patches/${id}`, { method: "DELETE" }),
    downloadUrl: (id: string, kind: "patch" | "package") => `/api/patches/${id}/download?kind=${kind}`,
  },

  verifications: {
    list: (params: { finding_id?: string; patch_id?: string } = {}) => {
      const query = new URLSearchParams();
      if (params.finding_id) query.set("finding_id", params.finding_id);
      if (params.patch_id) query.set("patch_id", params.patch_id);
      return request<Verification[]>(`/api/verifications?${query.toString()}`);
    },
    create: (patchId: string, payload: Record<string, unknown>) =>
      request<Verification>(`/api/patches/${patchId}/verifications`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },

  settings: {
    provider: () => request<ProviderSettings>("/api/settings/provider"),
    updateProvider: (payload: Record<string, unknown>) =>
      request<ProviderSettings>("/api/settings/provider", { method: "PUT", body: JSON.stringify(payload) }),
    deleteProvider: () => request<void>("/api/settings/provider", { method: "DELETE" }),
    testProvider: () =>
      request<{ ok: boolean; model: string; sample: string; latency_ms: number }>(
        "/api/settings/provider/test",
        { method: "POST" },
      ),
  },

  tools: () => request<ToolInfo[]>("/api/tools"),

  usage: {
    summary: () => request<UsageSummary>("/api/usage/summary"),
    activity: (days = 371) => request<UsageActivity>(`/api/usage/activity?days=${days}`),
    records: (
      params: { range?: string; start?: string; end?: string; limit?: number } = {},
    ) => {
      const query = new URLSearchParams();
      query.set("range", params.range ?? "7d");
      if (params.start) query.set("start", params.start);
      if (params.end) query.set("end", params.end);
      query.set("limit", String(params.limit ?? 200));
      return request<UsageRecords>(`/api/usage/records?${query.toString()}`);
    },
    exportUrl: (
      params: { range?: string; start?: string; end?: string } = {},
    ) => {
      const query = new URLSearchParams();
      query.set("range", params.range ?? "7d");
      if (params.start) query.set("start", params.start);
      if (params.end) query.set("end", params.end);
      return `/api/usage/export?${query.toString()}`;
    },
    reconcileExportUrl: (
      params: { range?: string; start?: string; end?: string } = {},
    ) => {
      const query = new URLSearchParams();
      query.set("range", params.range ?? "7d");
      if (params.start) query.set("start", params.start);
      if (params.end) query.set("end", params.end);
      return `/api/usage/export/reconcile?${query.toString()}`;
    },
  },

  account: {
    overview: () => request<AccountOverview>("/api/account"),
    updatePreferences: (payload: Partial<AccountPreferences>) =>
      request<AccountPreferences>("/api/account/preferences", {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    updateModelSource: (payload: { source: "builtin" | "personal"; builtin_model_id?: string }) =>
      request<AccountOverview>("/api/account/model-source", {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
  },

  points: {
    ledger: (limit = 50, offset = 0) =>
      request<PointsLedgerPage>(`/api/points/ledger?limit=${limit}&offset=${offset}`),
    grants: (limit = 100, offset = 0) =>
      request<PointsGrantPage>(`/api/points/grants?limit=${limit}&offset=${offset}`),
    checkin: () => request<CheckinResult>("/api/points/checkin", { method: "POST" }),
  },

  pet: {
    snapshot: () => request<PetSnapshot>("/api/pet"),
    patch: (payload: {
      revision: number;
      nickname?: string;
      preferences?: Partial<PetPreferences>;
    }) =>
      request<PetSnapshot>("/api/pet", {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    interact: (payload: {
      event_id: string;
      action: "pet" | "feed" | "play";
      expected_day: string;
    }) =>
      request<PetInteractionResult>("/api/pet/interact", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    updateEquipment: (payload: { revision: number; equipment: PetEquipment }) =>
      request<PetSnapshot>("/api/pet/equipment", {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
  },

  notifications: {
    summary: () => request<NotificationSummary>("/api/notifications/summary"),
    announcements: () => request<AnnouncementItem[]>("/api/notifications/announcements"),
    markRead: (id: string) =>
      request<NotificationSummary>(`/api/notifications/announcements/${id}/read`, {
        method: "POST",
      }),
    markAllRead: () =>
      request<NotificationSummary>("/api/notifications/read-all", { method: "POST" }),
  },

  feedback: {
    create: (payload: { kind: string; title: string; body: string; page_path: string }) =>
      request<FeedbackItem>("/api/feedback", { method: "POST", body: JSON.stringify(payload) }),
    mine: () => request<FeedbackItem[]>("/api/feedback/mine"),
    markRead: (id: string) =>
      request<FeedbackItem>(`/api/feedback/${id}/read`, { method: "POST" }),
  },

  admin: {
    models: {
      list: () => request<PlatformModelAdmin[]>("/api/admin/models"),
      create: (payload: Record<string, unknown>) =>
        request<PlatformModelAdmin>("/api/admin/models", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: Record<string, unknown>) =>
        request<PlatformModelAdmin>(`/api/admin/models/${id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
      remove: (id: string) => request<void>(`/api/admin/models/${id}`, { method: "DELETE" }),
      test: (id: string) =>
        request<{ ok: boolean; model: string; sample: string; latency_ms: number }>(
          `/api/admin/models/${id}/test`,
          { method: "POST" },
        ),
    },
    announcements: {
      list: () => request<AnnouncementAdmin[]>("/api/admin/announcements"),
      create: (payload: { title: string; body: string }) =>
        request<AnnouncementAdmin>("/api/admin/announcements", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: { title: string; body: string }) =>
        request<AnnouncementAdmin>(`/api/admin/announcements/${id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
      publish: (id: string) =>
        request<AnnouncementAdmin>(`/api/admin/announcements/${id}/publish`, { method: "POST" }),
      withdraw: (id: string) =>
        request<AnnouncementAdmin>(`/api/admin/announcements/${id}/withdraw`, { method: "POST" }),
      remove: (id: string) =>
        request<void>(`/api/admin/announcements/${id}`, { method: "DELETE" }),
    },
    feedback: {
      list: (status?: string) =>
        request<FeedbackAdminItem[]>(`/api/admin/feedback${status ? `?status=${status}` : ""}`),
      setStatus: (id: string, status: string) =>
        request<FeedbackAdminItem>(`/api/admin/feedback/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ status }),
        }),
      reply: (id: string, body: string) =>
        request<FeedbackAdminItem>(`/api/admin/feedback/${id}/replies`, {
          method: "POST",
          body: JSON.stringify({ body }),
        }),
    },
  },
};

export async function fetchAccountBundle(): Promise<AccountBundle> {
  const [overview, summary] = await Promise.all([api.account.overview(), api.notifications.summary()]);
  return { overview, summary };
}

export async function downloadWithAuth(path: string, filename: string): Promise<void> {
  const token = getToken();
  if (token === BUILTIN_PREVIEW_TOKEN) {
    const blob = new Blob(
      [`VulnHunter AI 静态演示文件：${filename}\n来源：${path}\n\n当前为纯前端静态体验环境，此文件为演示占位内容。\n`],
      { type: "text/plain;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return;
  }
  const response = await fetch(path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw new ApiError(response.status, "下载失败");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

interface StreamHandlers {
  onEvent: (event: ScanEvent) => void;
  onState: (state: { status: string; stage: string; progress: number }) => void;
  onDone?: () => void;
  signal: AbortSignal;
  after?: number;
}

export async function streamScan(scanId: string, handlers: StreamHandlers): Promise<void> {
  const token = getToken();
  if (token === BUILTIN_PREVIEW_TOKEN) {
    handlers.onState({ status: "completed", stage: "finished", progress: 100 });
    handlers.onDone?.();
    return;
  }
  const response = await fetch(`/api/scans/${scanId}/stream?after=${handlers.after ?? 0}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: handlers.signal,
  });
  if (!response.ok || !response.body) {
    // 首次连接失败也要通知页面，页面会按最后事件游标安排重连并显示暂停状态。
    handlers.onDone?.();
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const dataLines = chunk
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim());
        if (!dataLines.length) continue;
        try {
          const payload = JSON.parse(dataLines.join("\n"));
          if (payload.type === "event") handlers.onEvent(payload.event as ScanEvent);
          if (payload.type === "state") handlers.onState(payload.state);
        } catch {
          // ignore malformed frames
        }
      }
    }
  } catch (error) {
    if ((error as Error).name !== "AbortError") {
      // stream closed by server
    }
  } finally {
    handlers.onDone?.();
  }
}
