// 按用户 ID 记录首次进入与最近业务页，用于回访时跳过欢迎页并恢复上次位置。
// 只存允许的页面枚举；不存令牌、源码、对话或完整 URL。存储不可用时降级为内存。

type ResumePage =
  | "agent"
  | "workspace"
  | "scans"
  | "sources"
  | "patches"
  | "verification"
  | "profile"
  | "settings";

const PAGE_PATHS: Record<ResumePage, string> = {
  agent: "/agent",
  workspace: "/workspace",
  scans: "/scans",
  sources: "/sources",
  patches: "/patches",
  verification: "/verification",
  profile: "/profile",
  settings: "/settings",
};

const PAGES = Object.keys(PAGE_PATHS) as ResumePage[];

interface ResumeRecord {
  version: 1;
  reachedAgent: boolean;
  last: { page: ResumePage };
}

const memory = new Map<string, ResumeRecord>();

function storageKey(userId: string) {
  return `vh.resume.v1:${userId}`;
}

function isPage(value: unknown): value is ResumePage {
  return typeof value === "string" && (PAGES as string[]).includes(value);
}

function normalizePage(value: unknown): ResumePage | null {
  // 兼容旧记录里「Token 用量」的页面枚举。
  if (value === "usage") return "profile";
  return isPage(value) ? value : null;
}

export function readResume(userId: string): ResumeRecord | null {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ResumeRecord> | null;
      const page = parsed?.last ? normalizePage(parsed.last.page) : null;
      if (parsed && parsed.version === 1 && typeof parsed.reachedAgent === "boolean" && page) {
        return { version: 1, reachedAgent: parsed.reachedAgent, last: { page } };
      }
      return null;
    }
  } catch {
    // 存储被禁用或损坏时使用内存记录。
  }
  return memory.get(userId) ?? null;
}

function writeResume(userId: string, record: ResumeRecord) {
  memory.set(userId, record);
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(record));
  } catch {
    // 写入失败不影响本次会话，内存仍保留。
  }
}

/** 首次转场完成、Agent 可交互后调用。 */
export function markReachedAgent(userId: string) {
  writeResume(userId, { version: 1, reachedAgent: true, last: { page: "agent" } });
}

/** 仅在此前已完成首次进入后，更新最近业务页。 */
export function rememberPage(userId: string, page: ResumePage) {
  const prev = readResume(userId);
  if (!prev?.reachedAgent) return;
  writeResume(userId, { version: 1, reachedAgent: true, last: { page } });
}

export function pageForPath(pathname: string): ResumePage | null {
  const seg = pathname.split("/")[1] ?? "";
  if (!seg) return "agent";
  if (seg === "scans") return "scans";
  if (seg === "usage") return "profile";
  return isPage(seg) ? seg : null;
}

export function pathForPage(page: ResumePage): string {
  return PAGE_PATHS[page];
}

/** 登录成功后的落地地址：安全的回跳地址优先，否则恢复上次业务页，最后进入 Agent。 */
export function landingTarget(userId: string, from?: string | null): string {
  if (from && from.startsWith("/") && !from.startsWith("//")) {
    const path = from.split(/[?#]/)[0];
    if (path !== "/login") return from;
  }
  const record = readResume(userId);
  if (record?.reachedAgent && record.last.page !== "agent") {
    return pathForPage(record.last.page);
  }
  return "/agent";
}
