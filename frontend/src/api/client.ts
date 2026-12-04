import type {
  AuthResponse,
  Finding,
  FindingDetail,
  HealthInfo,
  Overview,
  PatchBrief,
  PatchDetail,
  Project,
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

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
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
}

function extractDetail(payload: unknown): string {
  if (!payload) return "";
  if (typeof payload === "string") return payload;
  if (Array.isArray(payload)) {
    return payload
      .map((item) => {
        if (item && typeof item === "object" && "msg" in item) {
          return String((item as { msg: unknown }).msg);
        }
        return "";
      })
      .filter(Boolean)
      .join("; ");
  }
  if (typeof payload === "object" && "detail" in payload) {
    return extractDetail((payload as { detail: unknown }).detail);
  }
  if (typeof payload === "object" && "message" in payload) {
    return String((payload as { message: unknown }).message);
  }
  return "";
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401) {
    clearToken();
    if (!path.includes("/auth/login")) {
      window.location.href = "/login";
    }
  }
  if (!response.ok) {
    let detail = "";
    try {
      detail = extractDetail(await response.json());
    } catch {
      detail = response.statusText;
    }
    throw new ApiError(response.status, detail || `请求失败（${response.status}）`);
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) return (await response.json()) as T;
  return (await response.text()) as unknown as T;
}

export const api = {
  login: (email: string, password: string) =>
    request<AuthResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  register: (email: string, name: string, password: string) =>
    request<AuthResponse>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, name, password }),
    }),
  me: () => request<User>("/api/auth/me"),
  health: () => request<HealthInfo>("/api/health"),
  overview: () => request<Overview>("/api/overview"),

  projects: {
    list: () => request<Project[]>("/api/projects"),
    create: (name: string, description = "") =>
      request<Project>("/api/projects", { method: "POST", body: JSON.stringify({ name, description }) }),
  },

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
    report: (id: string) => request<{ markdown: string; status: string; summary: string }>(`/api/scans/${id}/report`),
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
  },
};

export async function downloadWithAuth(path: string, filename: string): Promise<void> {
  const token = getToken();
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

export interface StreamHandlers {
  onEvent: (event: ScanEvent) => void;
  onState: (state: { status: string; stage: string; progress: number }) => void;
  onDone?: () => void;
  signal: AbortSignal;
  after?: number;
}

export async function streamScan(scanId: string, handlers: StreamHandlers): Promise<void> {
  const token = getToken();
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
