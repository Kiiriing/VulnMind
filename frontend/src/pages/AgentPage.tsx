import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { ScanDetail } from "../api/types";
import { useToast } from "../lib/context";
import { shortId } from "../lib/format";
import { useResizableWidth } from "../lib/useResizableWidth";

type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  kind?: "auth" | "error" | "done";
  scanId?: string;
  findingCount?: number;
  summary?: string;
  targetUrl?: string;
  objective?: string;
};

type PendingAuth = {
  msgId: string;
  url: string;
  objective: string;
  sourceId?: string;
  sourceName?: string;
};

type Attachment = {
  id: string;
  filename: string;
  file_count: number;
};

type AgentSnapshot = {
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

const AGENT_STORAGE_KEY = "vh.agentSession.v1";
const AGENT_STORE_KEY = "vh.agentSessions.v1";
const MAX_SNAPSHOT_MESSAGES = 100;
const MAX_SESSIONS = 10;

type AgentSession = {
  id: string;
  title: string;
  updatedAt: number;
  snapshot: AgentSnapshot;
};

type AgentStore = {
  currentId: string;
  sessions: AgentSession[];
};

function readAgentStore(): AgentStore | null {
  try {
    const raw = window.sessionStorage.getItem(AGENT_STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AgentStore | null;
    if (!parsed || !Array.isArray(parsed.sessions)) return null;
    const sessions = parsed.sessions.filter(
      (item) =>
        item &&
        typeof item.id === "string" &&
        item.snapshot &&
        Array.isArray(item.snapshot.messages) &&
        item.snapshot.messages.length,
    );
    if (!sessions.length) return null;
    const currentId = sessions.some((item) => item.id === parsed.currentId)
      ? parsed.currentId
      : sessions[0].id;
    return { currentId, sessions };
  } catch {
    return null;
  }
}

function writeAgentStore(store: AgentStore) {
  try {
    window.sessionStorage.setItem(AGENT_STORE_KEY, JSON.stringify(store));
  } catch {
    // 超出配额时只保留最近的几条会话，避免整个历史丢失。
    try {
      window.sessionStorage.setItem(
        AGENT_STORE_KEY,
        JSON.stringify({ ...store, sessions: store.sessions.slice(0, 4) }),
      );
    } catch {
      // 仍然失败则忽略，页面功能不受影响。
    }
  }
}

function sessionTitle(messages: Message[]): string {
  const first = messages.find((item) => item.role === "user");
  const text = first?.text.replace(/\s+/g, " ").trim() ?? "";
  if (text) return text.length > 24 ? `${text.slice(0, 24)}…` : text;
  if (messages.some((item) => item.scanId)) return "审查任务对话";
  return "新对话";
}

function sessionTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isBlankSession(item: AgentSession): boolean {
  return (
    item.snapshot.messages.length <= 1 && !item.snapshot.activeScanId && !item.snapshot.pendingAuth
  );
}

const WELCOME_TEXT =
  "我是 VulnHunter AI。发送目标网址或上传源码 ZIP，我会在隔离的 Kali 沙箱里自主选择工具、逐条执行，并把每一步命令与输出同步到右侧终端。开始前需要你确认对目标拥有测试授权。";

type Profile = {
  key: string;
  name: string;
  tag?: string;
  vendor: string;
  desc: string;
  cats: string[];
  steps: number;
};

type AgentMode = "web" | "source";

const SUGGESTIONS = [
  "检查 example.com 是否存在注入与敏感文件暴露",
  "评估 example.com 的登录接口风险",
  "扫描 example.com 的响应头与配置问题",
];

const TERMINAL_PROMPT = "agent@sandbox:~$";
const MAX_UPLOAD_MB = 100;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const REPO_PATTERN =
  /https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|gitee\.com|bitbucket\.org)\/[\w.-]+\/[\w.-]+/i;

const STEP_OPTIONS = [6, 12, 20, 30];

const WEB_CATS = ["recon", "web", "exploit", "builtin"];
const SOURCE_CATS = ["source", "builtin"];

const CATEGORY_LABEL: Record<string, string> = {
  recon: "侦察",
  web: "Web 扫描",
  exploit: "利用验证",
  source: "源码分析",
  builtin: "内置检查",
};

const PROFILES: Record<AgentMode, Profile[]> = {
  web: [
    {
      key: "auto",
      name: "自动分析",
      tag: "推荐",
      vendor: "自适应选择",
      desc: "先侦察目标，再按指纹挑选 Web 工具，覆盖注入、配置与暴露面等常见问题。",
      cats: ["recon", "web", "builtin"],
      steps: 12,
    },
    {
      key: "fast",
      name: "快速侦察",
      vendor: "低噪音",
      desc: "只做 DNS、子域、端口与指纹识别，不触发主动攻击，耗时最短。",
      cats: ["recon", "builtin"],
      steps: 6,
    },
    {
      key: "deep",
      name: "Web 深挖",
      tag: "20 轮",
      vendor: "模板 + 爬虫",
      desc: "在侦察基础上启用 Nikto、Nuclei、ZAP 等模板扫描，覆盖更完整的 Web 漏洞面。",
      cats: ["recon", "web", "builtin"],
      steps: 20,
    },
    {
      key: "exploit",
      name: "漏洞利用",
      tag: "高噪音",
      vendor: "主动验证",
      desc: "额外启用 SQL 注入、XSS、命令注入与凭据强度测试，流量更激进，需明确授权。",
      cats: ["recon", "web", "exploit", "builtin"],
      steps: 16,
    },
  ],
  source: [
    {
      key: "auto",
      name: "自动审计",
      tag: "推荐",
      vendor: "语义 + 规则",
      desc: "结合内置代码检索与 Semgrep 等静态工具，按风险优先级定位可疑代码。",
      cats: ["source", "builtin"],
      steps: 12,
    },
    {
      key: "quick",
      name: "快速扫描",
      vendor: "规则优先",
      desc: "只跑源码静态规则与依赖、密钥扫描，适合先摸底再深入。",
      cats: ["source"],
      steps: 6,
    },
    {
      key: "deep",
      name: "深度审计",
      tag: "20 轮",
      vendor: "全量工具",
      desc: "静态分析、代码检索、依赖与密钥扫描全开，轮数更多，覆盖更深。",
      cats: ["source", "builtin"],
      steps: 20,
    },
  ],
};

function readAgentSnapshot(): AgentSnapshot | null {
  try {
    const raw = window.sessionStorage.getItem(AGENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AgentSnapshot> | null;
    if (!parsed || !Array.isArray(parsed.messages) || !parsed.messages.length) return null;
    return {
      messages: parsed.messages,
      activeScanId: typeof parsed.activeScanId === "string" ? parsed.activeScanId : null,
      attachment: parsed.attachment ?? null,
      profileKey: typeof parsed.profileKey === "string" ? parsed.profileKey : "auto",
      cats: Array.isArray(parsed.cats)
        ? parsed.cats.filter((item) => typeof item === "string")
        : PROFILES.web[0].cats,
      maxSteps: typeof parsed.maxSteps === "number" ? parsed.maxSteps : PROFILES.web[0].steps,
      input: typeof parsed.input === "string" ? parsed.input : "",
      pendingAuth: parsed.pendingAuth ?? null,
      authChecked: Boolean(parsed.authChecked),
    };
  } catch {
    return null;
  }
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function extractTarget(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i) || text.match(/\b[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s"'<>]*)?/i);
  if (!match) return null;
  let url = match[0].replace(/[，。；、.,;!?]+$/, "");
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes(".")) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function sameCats(left: string[], right: string[]) {
  return left.length === right.length && left.every((item) => right.includes(item));
}

export default function AgentPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  // 切换模块会卸载本组件，用 sessionStorage 快照恢复会话，避免挖掘进度被重置。
  const [initialStore] = useState<AgentStore | null>(readAgentStore);
  const [initialSnapshot] = useState<AgentSnapshot | null>(() => {
    const live = readAgentSnapshot();
    const record = initialStore?.sessions.find((item) => item.id === initialStore.currentId);
    // 历史快照不含输入草稿，切换模块时用当前会话快照补齐。
    if (record) return { ...record.snapshot, input: live?.input ?? "" };
    return live;
  });
  const [sessionId, setSessionId] = useState(() => initialStore?.currentId ?? uid());
  const [history, setHistory] = useState<AgentSession[]>(initialStore?.sessions ?? []);
  const historyRef = useRef<AgentSession[]>(initialStore?.sessions ?? []);
  const historyMenuRef = useRef<HTMLDivElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>(() =>
    initialSnapshot && initialSnapshot.messages.length
      ? initialSnapshot.messages
      : [{ id: uid(), role: "assistant", text: WELCOME_TEXT }],
  );
  const [input, setInput] = useState(initialSnapshot?.input ?? "");
  const [authChecked, setAuthChecked] = useState(initialSnapshot?.authChecked ?? false);
  const [pendingAuth, setPendingAuth] = useState<PendingAuth | null>(initialSnapshot?.pendingAuth ?? null);
  const [attachment, setAttachment] = useState<Attachment | null>(initialSnapshot?.attachment ?? null);

  const [strategyOpen, setStrategyOpen] = useState(false);
  const [profileKey, setProfileKey] = useState(initialSnapshot?.profileKey ?? "auto");
  const [cats, setCats] = useState<string[]>(initialSnapshot?.cats ?? PROFILES.web[0].cats);
  const [maxSteps, setMaxSteps] = useState(initialSnapshot?.maxSteps ?? PROFILES.web[0].steps);

  const [activeScanId, setActiveScanId] = useState<string | null>(() => {
    const target = new URLSearchParams(window.location.search).get("scan");
    if (target && /^[0-9a-f]{16,32}$/i.test(target)) return target;
    return initialSnapshot?.activeScanId ?? null;
  });
  const [searchParams, setParams] = useSearchParams();

  useEffect(() => {
    const target = searchParams.get("scan");
    if (target && /^[0-9a-f]{16,32}$/i.test(target)) setActiveScanId(target);
  }, [searchParams]);

  // 快照恢复了任务但 URL 缺少 scan 参数时补回去，刷新后仍能定位任务。
  useEffect(() => {
    if (!activeScanId) return;
    if (new URLSearchParams(window.location.search).get("scan") === activeScanId) return;
    const next = new URLSearchParams(window.location.search);
    next.set("scan", activeScanId);
    setParams(next, { replace: true });
    // 仅在首次挂载时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const snapshot: AgentSnapshot = {
      messages: messages.slice(-MAX_SNAPSHOT_MESSAGES),
      activeScanId,
      attachment,
      profileKey,
      cats,
      maxSteps,
      input,
      pendingAuth,
      authChecked,
    };
    try {
      window.sessionStorage.setItem(AGENT_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // 隐私模式或配额不足时忽略，不影响页面功能。
    }
  }, [messages, activeScanId, attachment, profileKey, cats, maxSteps, input, pendingAuth, authChecked]);

  // 把当前会话写入历史，切换「新会话」后仍可回到之前的对话。
  useEffect(() => {
    const record: AgentSession = {
      id: sessionId,
      title: sessionTitle(messages),
      updatedAt: Date.now(),
      snapshot: {
        messages: messages.slice(-MAX_SNAPSHOT_MESSAGES),
        activeScanId,
        attachment,
        profileKey,
        cats,
        maxSteps,
        input: "",
        pendingAuth,
        authChecked,
      },
    };
    const sessions = [
      record,
      ...historyRef.current.filter((item) => item.id !== sessionId),
    ].slice(0, MAX_SESSIONS);
    historyRef.current = sessions;
    setHistory(sessions);
    writeAgentStore({ currentId: sessionId, sessions });
  }, [messages, activeScanId, attachment, profileKey, cats, maxSteps, pendingAuth, authChecked, sessionId]);

  useEffect(() => {
    if (!historyOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!historyMenuRef.current?.contains(event.target as Node)) setHistoryOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [historyOpen]);

  useEffect(() => {
    if (!historyOpen) setConfirmDeleteId(null);
  }, [historyOpen]);

  const chatRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const announced = useRef<Set<string>>(new Set());
  const split = useResizableWidth({
    initial: Math.round(window.innerWidth * 0.5),
    min: 380,
    max: Math.round(window.innerWidth * 0.66),
    storageKey: "vh.agentSplit",
  });
  const splitY = useResizableWidth({
    axis: "y",
    initial: Math.round(window.innerHeight * 0.52),
    min: 220,
    max: Math.round(window.innerHeight * 0.82),
    storageKey: "vh.agentSplitY",
  });
  const narrow = () => window.matchMedia("(max-width: 1080px)").matches;

  const mode: AgentMode = attachment ? "source" : "web";
  const profiles = PROFILES[mode];
  const modeCats = mode === "source" ? SOURCE_CATS : WEB_CATS;

  const detail = useQuery({
    queryKey: ["scan", activeScanId],
    queryFn: () => api.scans.get(activeScanId as string),
    enabled: Boolean(activeScanId),
    refetchInterval: (query) => {
      const data = query.state.data as ScanDetail | undefined;
      // 实时进度由 SSE 推送，轮询只做兜底；2.5 秒足够，过密会放大数据库查询。
      return data && (data.status === "running" || data.status === "queued") ? 2500 : false;
    },
    refetchIntervalInBackground: false,
  });

  const scan = detail.data;
  const running = scan?.status === "running" || scan?.status === "queued";

  const toolsQuery = useQuery({
    queryKey: ["tools"],
    queryFn: () => api.tools(),
    staleTime: 5 * 60 * 1000,
  });

  // 仅在 web/source 模式真正切换时套用预设，避免挂载时覆盖快照恢复的策略。
  const prevMode = useRef<AgentMode>(mode);
  useEffect(() => {
    if (prevMode.current === mode) return;
    prevMode.current = mode;
    const preset = PROFILES[mode][0];
    setProfileKey(preset.key);
    setCats(preset.cats);
    setMaxSteps(preset.steps);
  }, [mode]);

  useEffect(() => {
    if (!strategyOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setStrategyOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [strategyOpen]);

  const uploadSource = useMutation({
    mutationFn: (file: File) => api.sources.upload(file),
    onSuccess: (data) => {
      setAttachment({ id: data.id, filename: data.filename, file_count: data.file_count });
      toast.push(`已索引 ${data.filename} 中的 ${data.file_count} 个文件`, "success");
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const pickSource = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (!picked) return;
    if (!/\.zip$/i.test(picked.name)) {
      toast.push("目前只支持 ZIP 源码包", "error");
      return;
    }
    if (picked.size > MAX_UPLOAD_BYTES) {
      toast.push(`压缩包不能超过 ${MAX_UPLOAD_MB} MB`, "error");
      return;
    }
    uploadSource.mutate(picked);
  };

  const buildOptions = (): Record<string, unknown> => {
    const available = modeCats.filter((cat) =>
      (toolsQuery.data ?? []).some((tool) => tool.category === cat),
    );
    const allSelected = available.every((cat) => cats.includes(cat));
    const options: Record<string, unknown> = {
      enable_exploitation: cats.includes("exploit"),
      max_steps: maxSteps,
    };
    if (!allSelected) {
      const names = (toolsQuery.data ?? [])
        .filter((tool) => modeCats.includes(tool.category) && cats.includes(tool.category))
        .map((tool) => tool.name);
      if (names.length) options.allowed_tools = names;
    }
    return options;
  };

  // 同一份提交内容复用同一个幂等键：响应丢失后重试不会重复入队。
  const scanKeys = useRef<Map<string, string>>(new Map());

  const createScan = useMutation({
    mutationFn: (payload: {
      url: string;
      objective: string;
      sourceId?: string;
      sourceName?: string;
      options: Record<string, unknown>;
    }) => {
      const signature = JSON.stringify(payload);
      let key = scanKeys.current.get(signature);
      if (!key) {
        key =
          typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now());
        scanKeys.current.set(signature, key);
      }
      if (payload.sourceId) {
        return api.scans.create(
          {
            mode: "source",
            source_version_id: payload.sourceId,
            objective: payload.objective,
            authorization_confirmed: true,
            project_name: payload.sourceName,
            options: payload.options,
          },
          key,
        );
      }
      return api.scans.create(
        {
          mode: "web",
          target_url: payload.url,
          objective: payload.objective,
          authorization_confirmed: true,
          project_name: new URL(payload.url).hostname,
          options: payload.options,
        },
        key,
      );
    },
    onSuccess: (created, payload) => {
      scanKeys.current.delete(JSON.stringify(payload));
      setMessages((current) => [
        ...current.map((item) =>
          item.kind === "auth" ? { ...item, kind: undefined, text: "授权已确认，任务已提交。" } : item,
        ),
        {
          id: uid(),
          role: "assistant",
          text: payload.sourceId
            ? "源码索引已就绪，正在沙箱中做静态审查。我会先梳理入口与依赖，再按风险优先级逐项检查，右侧终端会实时显示读取文件和运行工具的过程。"
            : "任务已创建，正在隔离沙箱中执行。我会先抓取页面，再根据观察结果选择工具；右侧终端会实时显示我下达的指令和执行结果。",
        },
      ]);
      setPendingAuth(null);
      setAuthChecked(false);
      setAttachment(null);
      setActiveScanId(created.id);
      setParams({ scan: created.id }, { replace: true });
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      toast.push(`审查任务已创建 · ${payload.url || payload.sourceName}`, "success");
    },
    onError: (err: Error) => {
      setMessages((current) => [
        ...current.filter((item) => item.kind !== "auth"),
        { id: uid(), role: "assistant", kind: "error", text: `创建任务失败：${err.message}` },
      ]);
      setPendingAuth(null);
    },
  });

  const cancelScan = useMutation({
    mutationFn: (scanId: string) => api.scans.cancel(scanId),
    onSuccess: (_, scanId) => {
      toast.push("已请求终止当前任务", "info");
      queryClient.invalidateQueries({ queryKey: ["scan", scanId] });
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const stopScan = () => {
    if (!activeScanId || cancelScan.isPending) return;
    cancelScan.mutate(activeScanId);
  };

  useEffect(() => {
    const data = detail.data;
    if (!data) return;
    if (!["completed", "failed", "cancelled"].includes(data.status)) return;
    const key = `${data.id}:${data.status}`;
    if (announced.current.has(key)) return;
    announced.current.add(key);
    setMessages((current) => {
      // 重挂载后快照里已有该任务的终态消息，避免重复追加。
      if (current.some((item) => item.scanId === data.id)) return current;
      if (data.status === "completed") {
        return [
          ...current,
          {
            id: uid(),
            role: "assistant",
            kind: "done",
            scanId: data.id,
            findingCount: data.finding_count,
            summary: data.summary || "",
            text: `审查完成，共发现 ${data.finding_count} 个问题。${data.summary ? `\n\n${data.summary}` : ""}`,
          },
        ];
      }
      if (data.status === "failed") {
        return [
          ...current,
          {
            id: uid(),
            role: "assistant",
            kind: "error",
            scanId: data.id,
            text: `审查失败：${data.error || data.stopped_reason || "未知原因"}`,
          },
        ];
      }
      return [
        ...current,
        { id: uid(), role: "assistant", scanId: data.id, text: "任务已取消。可以发送新的网址重新开始。" },
      ];
    });
  }, [detail.data]);

  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [messages, scan?.progress, scan?.stage]);

  const terminalLines = scan?.steps ?? [];
  const lastToolEvent = useMemo(() => {
    const events = scan?.events ?? [];
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].kind === "tool") return events[i];
    }
    return null;
  }, [scan?.events]);

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
  }, [terminalLines.length, lastToolEvent?.id, scan?.progress]);

  const thoughts = useMemo(() => {
    const events = scan?.events ?? [];
    return events
      .filter((item) => item.kind === "thought")
      .slice(-2)
      .map((item) => item.message);
  }, [scan?.events]);

  const toolCalls = useMemo(() => {
    const events = scan?.events ?? [];
    return events.filter((item) => item.kind === "tool").slice(-4);
  }, [scan?.events]);

  const runningCommand = useMemo(() => {
    if (!running || !lastToolEvent) return null;
    if (!lastToolEvent.message.startsWith("运行")) return null;
    const argv = lastToolEvent.payload?.argv;
    if (Array.isArray(argv) && argv.length) return argv.join(" ");
    return lastToolEvent.message.replace(/^运行\s*/, "");
  }, [running, lastToolEvent]);

  const activePreset =
    profileKey === "custom"
      ? undefined
      : profiles.find((item) => item.key === profileKey) ??
        profiles.find((item) => item.steps === maxSteps && sameCats(item.cats, cats));
  const activeKey = activePreset?.key ?? "custom";
  const activeName = activePreset?.name ?? "自定义";
  const activeDesc =
    activePreset?.desc ?? "按需组合工具类别与轮数，适合已经明确检查范围的场景。";

  const categoryItems = modeCats
    .map((cat) => ({
      key: cat,
      label: CATEGORY_LABEL[cat] ?? cat,
      count: (toolsQuery.data ?? []).filter((tool) => tool.category === cat).length,
    }))
    .filter((item) => item.count > 0);

  const selectedToolCount = (toolsQuery.data ?? []).filter(
    (tool) => modeCats.includes(tool.category) && cats.includes(tool.category),
  ).length;

  const applyProfile = (key: string) => {
    const preset = profiles.find((item) => item.key === key);
    if (!preset) return;
    setProfileKey(key);
    setCats(preset.cats);
    setMaxSteps(preset.steps);
  };

  const applyCustom = () => {
    setProfileKey("custom");
  };

  const toggleCategory = (cat: string) => {
    setCats((current) => {
      const next = current.includes(cat)
        ? current.filter((item) => item !== cat)
        : [...current, cat];
      return next.length ? next : current;
    });
    setProfileKey("custom");
  };

  const changeSteps = (steps: number) => {
    setMaxSteps(steps);
    setProfileKey("custom");
  };

  const send = () => {
    if (running) {
      toast.push("当前任务仍在执行，请先终止或等待完成", "info");
      return;
    }
    const text = input.trim();
    if (!text && !attachment) return;
    const bundle = attachment;
    setInput("");
    setMessages((current) => [
      ...current,
      { id: uid(), role: "user", text: text || `审查源码包 ${bundle?.filename ?? ""}` },
    ]);

    if (bundle) {
      const msgId = uid();
      setAuthChecked(false);
      setPendingAuth({
        msgId,
        url: "",
        objective: text || `审查源码包 ${bundle.filename} 中的安全问题`,
        sourceId: bundle.id,
        sourceName: bundle.filename,
      });
      setMessages((current) => [
        ...current,
        {
          id: msgId,
          role: "assistant",
          kind: "auth",
          text: `已读取源码包 ${bundle.filename}（索引 ${bundle.file_count} 个文件）。我会按「${activeName} · ${maxSteps} 轮」在沙箱里做静态审查：先梳理入口与依赖，再按风险优先级检查注入、越权、敏感信息与不安全配置。请确认你拥有对该代码的审查授权。`,
        },
      ]);
      return;
    }

    if (REPO_PATTERN.test(text)) {
      setMessages((current) => [
        ...current,
        {
          id: uid(),
          role: "assistant",
          text: "当前环境暂不支持直接从仓库地址拉取代码。请在仓库页面选择 Code → Download ZIP 下载后，点输入框右侧的回形针上传，我会立即建立索引并开始审查。",
        },
      ]);
      return;
    }

    const target = extractTarget(text);
    if (!target) {
      setMessages((current) => [
        ...current,
        {
          id: uid(),
          role: "assistant",
          text: running
            ? "当前任务仍在沙箱中执行，右侧终端会持续更新。你也可以点回形针上传源码 ZIP，或直接发送新的完整网址（https://…）开始另一轮审查。"
            : "我需要一个完整的目标网址才能开始挖掘，例如 https://example.com/login。如果是要审源码，点输入框右侧的回形针上传 ZIP 源码包即可。",
        },
      ]);
      return;
    }
    const msgId = uid();
    setAuthChecked(false);
    setPendingAuth({ msgId, url: target, objective: text });
    setMessages((current) => [
      ...current,
      {
        id: msgId,
        role: "assistant",
        kind: "auth",
        targetUrl: target,
        objective: text,
        text: `准备按「${activeName} · ${maxSteps} 轮」对 ${target} 发起隔离沙箱审查：抓取页面、识别技术栈，再按风险优先级调用 ${selectedToolCount || "已配置的"} 个工具检查注入、敏感文件、配置与认证相关问题。请确认你拥有对该目标的合法测试授权。`,
      },
    ]);
  };

  const startAuthorized = () => {
    if (!pendingAuth || !authChecked) return;
    createScan.mutate({
      url: pendingAuth.url,
      objective: pendingAuth.objective,
      sourceId: pendingAuth.sourceId,
      sourceName: pendingAuth.sourceName,
      options: buildOptions(),
    });
  };

  const applySession = (record: AgentSession) => {
    setSessionId(record.id);
    setMessages(record.snapshot.messages);
    setActiveScanId(record.snapshot.activeScanId);
    setAttachment(record.snapshot.attachment);
    setProfileKey(record.snapshot.profileKey);
    setCats(record.snapshot.cats);
    setMaxSteps(record.snapshot.maxSteps);
    setPendingAuth(record.snapshot.pendingAuth);
    setAuthChecked(record.snapshot.authChecked);
    setInput("");
    setStrategyOpen(false);
    const next = new URLSearchParams(window.location.search);
    if (record.snapshot.activeScanId) next.set("scan", record.snapshot.activeScanId);
    else next.delete("scan");
    setParams(next, { replace: true });
  };

  const switchSession = (id: string) => {
    setHistoryOpen(false);
    if (id === sessionId) return;
    const record = historyRef.current.find((item) => item.id === id);
    if (!record) return;
    applySession(record);
  };

  const startBlankSession = () => {
    const nextId = uid();
    setSessionId(nextId);
    setMessages([
      {
        id: uid(),
        role: "assistant",
        text: "新的会话已开始。发送目标网址或上传源码 ZIP，我会在沙箱中继续挖掘。",
      },
    ]);
    setActiveScanId(null);
    setParams({}, { replace: true });
    setPendingAuth(null);
    setAuthChecked(false);
    setAttachment(null);
    setInput("");
    setStrategyOpen(false);
    setHistoryOpen(false);
    return nextId;
  };

  const deleteSession = (id: string) => {
    setConfirmDeleteId(null);
    const target = historyRef.current.find((item) => item.id === id);
    if (!target) return;
    if (id === sessionId && running) {
      toast.push("任务执行中，结束后才能删除当前对话", "info");
      return;
    }
    const remaining = historyRef.current.filter((item) => item.id !== id);
    historyRef.current = remaining;
    setHistory(remaining);
    if (id === sessionId) {
      const next = remaining[0];
      const nextId = next ? next.id : startBlankSession();
      if (next) applySession(next);
      writeAgentStore({ currentId: nextId, sessions: remaining });
    } else {
      writeAgentStore({ currentId: sessionId, sessions: remaining });
    }
    toast.push("对话已删除", "success");
    if (!remaining.length) setHistoryOpen(false);
  };

  const resetSession = () => {
    if (running) return;
    // 当前会话已写入历史，这里只切换到一条新会话；顺手清掉空白会话避免堆积。
    const cleaned = historyRef.current.filter((item) => !isBlankSession(item));
    historyRef.current = cleaned;
    setHistory(cleaned);
    startBlankSession();
  };

  const showSuggestions = messages.length <= 1 && !strategyOpen && !attachment;

  return (
    <div
      className="agent-page"
      style={
        {
          "--agent-left": `${split.width}px`,
          "--agent-top": `${splitY.width}px`,
        } as CSSProperties
      }
    >
      <section className="agent-chat">
        <header className="agent-chat-head">
          <div className="agent-brand">
            <div className="agent-avatar">VH</div>
            <div className="agent-brand-text">
              <strong>VulnHunter AI</strong>
              <span>
                <i className={`agent-live-dot ${running ? "busy" : ""}`} />
                {running ? `沙箱执行中 · ${scan?.progress ?? 0}%` : "Kali 沙箱已就绪"}
              </span>
            </div>
          </div>
          <div className="agent-head-actions">
            <div className="agent-history" ref={historyMenuRef}>
              <button
                className={`agent-head-btn ${historyOpen ? "active" : ""}`}
                onClick={() => setHistoryOpen((value) => !value)}
                aria-haspopup="menu"
                aria-expanded={historyOpen}
                title="切换历史对话"
              >
                对话记录
                <span className="agent-history-count">{history.length}</span>
              </button>
              {historyOpen ? (
                <div className="agent-history-menu" role="menu">
                  <div className="agent-history-head">
                    <span className="agent-history-label">对话记录</span>
                    <span className="agent-history-total">{history.length}</span>
                  </div>
                  <div className="agent-history-list">
                    {history.map((item, index) => (
                      <div
                        key={item.id}
                        className={`agent-history-item ${item.id === sessionId ? "current" : ""}`}
                        style={{ animationDelay: `${Math.min(index, 6) * 26}ms` }}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          className="agent-history-main"
                          onClick={() => switchSession(item.id)}
                        >
                          <span className="agent-history-glyph" aria-hidden="true">
                            ›_
                          </span>
                          <span className="agent-history-body">
                            <span className="agent-history-title">{item.title}</span>
                            <span className="agent-history-meta">
                              {item.id === sessionId ? (
                                <span className="agent-history-badge">当前</span>
                              ) : null}
                              <span className="agent-history-count-chat">
                                {item.snapshot.messages.length} 条消息
                              </span>
                              <span className="agent-history-dot">·</span>
                              <span>{sessionTime(item.updatedAt)}</span>
                            </span>
                          </span>
                          {item.id === sessionId ? (
                            <span className="agent-history-pulse" aria-hidden="true" />
                          ) : null}
                        </button>
                        <button
                          type="button"
                          className={`agent-history-del ${confirmDeleteId === item.id ? "armed" : ""}`}
                          disabled={item.id === sessionId && running}
                          title={
                            item.id === sessionId && running
                              ? "任务执行中，结束后才能删除该对话"
                              : confirmDeleteId === item.id
                                ? "再次点击确认删除"
                                : "删除该对话"
                          }
                          aria-label="删除该对话"
                          onClick={() => {
                            if (confirmDeleteId === item.id) deleteSession(item.id);
                            else setConfirmDeleteId(item.id);
                          }}
                        >
                          {confirmDeleteId === item.id ? (
                            "确认删除"
                          ) : (
                            <svg
                              viewBox="0 0 24 24"
                              width="12"
                              height="12"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" />
                            </svg>
                          )}
                        </button>
                      </div>
                    ))}
                    {!history.length ? (
                      <div className="agent-history-empty">还没有历史对话</div>
                    ) : null}
                  </div>
                  <div className="agent-history-foot">会话仅保存在当前浏览器 · 最多保留 10 条</div>
                </div>
              ) : null}
            </div>
            <Link className="agent-head-btn" to="/scans">
              审查任务
            </Link>
            <button
              className="agent-head-btn"
              onClick={resetSession}
              disabled={running}
              title={running ? "任务执行中，结束后可开启新会话" : undefined}
            >
              新会话
            </button>
          </div>
        </header>

        <div className="agent-messages" ref={chatRef}>
          {messages.map((item) => (
            <div key={item.id} className={`agent-msg ${item.role}`}>
              {item.role === "assistant" ? <div className="agent-avatar sm">VH</div> : null}
              <div className={`agent-msg-body ${item.role === "user" ? "bubble" : ""}`}>
                {item.role === "assistant" ? <div className="agent-name">VulnHunter AI</div> : null}
                {item.kind === "done" ? (
                  <div className="agent-done-card">
                    <div className="agent-done-top">
                      <span className="agent-done-check" aria-hidden="true">
                        <svg
                          viewBox="0 0 24 24"
                          width="13"
                          height="13"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M5 12.5l4.5 4.5L19 7.5" />
                        </svg>
                      </span>
                      <span className="agent-done-labels">
                        <span className="agent-done-title">审查完成</span>
                        <span className="agent-done-sub">
                          {item.scanId ? `SCAN ${shortId(item.scanId)}` : "任务已结束"}
                        </span>
                      </span>
                      <span className="agent-done-tag">已完成</span>
                    </div>
                    {typeof item.findingCount === "number" ? (
                      <div className={`agent-done-metric ${item.findingCount === 0 ? "clear" : ""}`}>
                        <strong>{item.findingCount}</strong>
                        <span>{item.findingCount === 0 ? "未发现可确认的问题" : "个问题已写入工作台"}</span>
                      </div>
                    ) : null}
                    <div className="agent-done-summary">{item.summary || item.text}</div>
                    {item.scanId ? (
                      <div className="agent-done-actions">
                        <Link className="agent-done-link primary" to="/workspace">
                          去问题工作台
                          <svg
                            viewBox="0 0 24 24"
                            width="12"
                            height="12"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M5 12h13M13 6l6 6-6 6" />
                          </svg>
                        </Link>
                        <Link className="agent-done-link" to={`/scans/${item.scanId}`}>
                          查看任务详情
                        </Link>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className={`agent-text ${item.kind === "error" ? "danger" : ""}`}>{item.text}</div>
                )}
                {item.kind === "auth" ? (
                  <div className="agent-auth-card">
                    <div className="agent-auth-title">
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 3l8 4v6c0 4.5-3.4 7.7-8 8-4.6-.3-8-3.5-8-8V7z" />
                        <path d="M9 12l2 2 4-4" />
                      </svg>
                      需要授权确认
                    </div>
                    <label className="agent-check">
                      <input
                        type="checkbox"
                        checked={authChecked && pendingAuth?.msgId === item.id}
                        onChange={(event) => setAuthChecked(event.target.checked)}
                      />
                      <span>我确认对该目标拥有合法测试授权，并理解扫描流量会从沙箱网络发出。</span>
                    </label>
                    <div className="agent-auth-actions">
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={createScan.isPending || !authChecked || pendingAuth?.msgId !== item.id}
                        onClick={startAuthorized}
                      >
                        {createScan.isPending ? <span className="spinner dark" /> : null}
                        开始审查
                      </button>
                      <button
                        className="btn btn-sm btn-ghost"
                        disabled={createScan.isPending}
                        onClick={() => {
                          setMessages((current) =>
                            current.map((msg) =>
                              msg.id === item.id
                                ? { ...msg, kind: undefined, text: "已取消，未创建任务。" }
                                : msg,
                            ),
                          );
                          setPendingAuth(null);
                          setAuthChecked(false);
                        }}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ))}

          {running ? (
            <div className="agent-activity">
              <div className="agent-activity-head">
                <span className="agent-pulse" />
                <strong>正在思考</strong>
                <span className="agent-activity-stage">{scan?.stage}</span>
                <span className="agent-activity-pct">{scan?.progress ?? 0}%</span>
              </div>
              <div className="agent-meter">
                <span style={{ width: `${Math.max(3, scan?.progress ?? 0)}%` }} />
              </div>
              {thoughts.length ? (
                <div className="agent-thought">
                  {thoughts.map((item, index) => (
                    <p key={index}>{item}</p>
                  ))}
                </div>
              ) : null}
              {toolCalls.length ? (
                <div className="agent-tools">
                  {toolCalls.map((item, index) => (
                    <span
                      key={item.id}
                      className={`agent-tool-chip ${index === toolCalls.length - 1 ? "live" : ""}`}
                    >
                      <i />
                      {item.message.length > 46 ? `${item.message.slice(0, 46)}…` : item.message}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="agent-composer">
          {showSuggestions ? (
            <div className="agent-suggests">
              {SUGGESTIONS.map((item) => (
                <button key={item} className="agent-suggest" onClick={() => setInput(item)}>
                  {item}
                </button>
              ))}
            </div>
          ) : null}

          <div className={`agent-compose ${strategyOpen ? "open" : ""}`}>
            {uploadSource.isPending || attachment ? (
              <div className="agent-attach-chip">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 7h10l6 6v8H4zM14 7v6h6" />
                </svg>
                <span className="agent-attach-name">
                  {uploadSource.isPending ? "正在上传并索引源码…" : attachment?.filename}
                </span>
                {attachment && !uploadSource.isPending ? (
                  <>
                    <span className="muted-2">{attachment.file_count} 个文件</span>
                    <button
                      className="agent-attach-remove"
                      onClick={() => setAttachment(null)}
                      aria-label="移除源码包"
                    >
                      ×
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}

            <textarea
              className="agent-input"
              rows={1}
              placeholder={running ? "任务执行中，请先终止或等待完成" : "回复，或在下方选择审查策略"}
              value={input}
              disabled={running}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  send();
                }
              }}
            />

            <div className="agent-compose-bar">
              <button
                className={`agent-strategy ${strategyOpen ? "open" : ""}`}
                onClick={() => setStrategyOpen((current) => !current)}
                aria-expanded={strategyOpen}
                aria-haspopup="dialog"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 6h10M4 12h6M4 18h12" />
                  <circle cx="17" cy="6" r="2" />
                  <circle cx="13" cy="12" r="2" />
                  <circle cx="19" cy="18" r="2" />
                </svg>
                <span>{activeName}</span>
                <span className="agent-strategy-meta">· {maxSteps} 轮</span>
                <svg className="agent-strategy-caret" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 15l6-6 6 6" />
                </svg>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,application/zip"
                hidden
                onChange={pickSource}
              />
              <button
                className="agent-icon-btn"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadSource.isPending || running}
                title={running ? "任务执行中，结束后可上传源码包" : `上传源码包 ZIP（不超过 ${MAX_UPLOAD_MB} MB）`}
                aria-label="上传源码包"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 11.5l-8.5 8.5a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8" />
                </svg>
              </button>

              <div className="agent-compose-tools">
                {running ? (
                  <button
                    className="agent-send stop"
                    disabled={cancelScan.isPending}
                    onClick={stopScan}
                    title="终止当前任务"
                    aria-label="终止任务"
                  >
                    {cancelScan.isPending ? (
                      <span className="spinner dark" />
                    ) : (
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                        <rect x="6" y="6" width="12" height="12" rx="2.5" />
                      </svg>
                    )}
                  </button>
                ) : (
                  <button
                    className="agent-send"
                    disabled={(!input.trim() && !attachment) || uploadSource.isPending}
                    onClick={send}
                    aria-label="发送"
                  >
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 19V5M6 11l6-6 6 6" />
                    </svg>
                  </button>
                )}
              </div>
            </div>
          </div>

          {strategyOpen ? (
            <>
              <div className="agent-pop-mask" onClick={() => setStrategyOpen(false)} />
              <div className="agent-popover" role="dialog" aria-label="审查策略">
                <div className="agent-pop-list">
                  <div className="agent-pop-label">审查策略</div>
                  {profiles.map((item) => (
                    <button
                      key={item.key}
                      className={`agent-preset ${activeKey === item.key ? "active" : ""}`}
                      onClick={() => applyProfile(item.key)}
                    >
                      <span className="agent-preset-main">
                        <span className="agent-preset-name">
                          {item.name}
                          {item.tag ? <em>{item.tag}</em> : null}
                        </span>
                        <span className="agent-preset-sub">{item.vendor}</span>
                      </span>
                      {activeKey === item.key ? (
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M5 13l4 4 10-10" />
                        </svg>
                      ) : null}
                    </button>
                  ))}
                  <button
                    className={`agent-preset agent-preset-custom ${activeKey === "custom" ? "active" : ""}`}
                    onClick={applyCustom}
                  >
                    <span className="agent-preset-main">
                      <span className="agent-preset-name">自定义</span>
                      <span className="agent-preset-sub">手动组合工具与轮数</span>
                    </span>
                    {activeKey === "custom" ? (
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M5 13l4 4 10-10" />
                      </svg>
                    ) : null}
                  </button>
                </div>

                <div className="agent-pop-detail">
                  <div className="agent-detail-head">
                    <strong>{activeName}</strong>
                    <span>
                      {selectedToolCount} 个工具 · {maxSteps} 轮
                    </span>
                  </div>
                  <p className="agent-detail-desc">{activeDesc}</p>

                  <div className="agent-detail-rows">
                    <div>
                      <span>工具范围</span>
                      <b>{cats.map((cat) => CATEGORY_LABEL[cat] ?? cat).join(" / ")}</b>
                    </div>
                    <div>
                      <span>最大轮数</span>
                      <b>{maxSteps}</b>
                    </div>
                    {mode === "web" ? (
                      <div>
                        <span>利用验证</span>
                        <b className={cats.includes("exploit") ? "on" : ""}>
                          {cats.includes("exploit") ? "已启用" : "未启用"}
                        </b>
                      </div>
                    ) : null}
                  </div>

                  <div className="agent-detail-block">
                    <div className="agent-detail-label">
                      轮数<span>AI 规划—执行的最大循环次数</span>
                    </div>
                    <div className="agent-seg">
                      {STEP_OPTIONS.map((step) => (
                        <button
                          key={step}
                          className={maxSteps === step ? "active" : ""}
                          onClick={() => changeSteps(step)}
                        >
                          {step} 轮
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="agent-detail-block">
                    <div className="agent-detail-label">工具类别</div>
                    <div className="agent-cats">
                      {categoryItems.map((item) => (
                        <button
                          key={item.key}
                          className={`agent-cat ${cats.includes(item.key) ? "on" : ""}`}
                          onClick={() => toggleCategory(item.key)}
                        >
                          {item.label}
                          <i>{item.count}</i>
                        </button>
                      ))}
                    </div>
                  </div>

                  <p className="agent-detail-foot">工具越少单轮越快，轮数越多覆盖越深。</p>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </section>

      <div
        className={`agent-split ${split.dragging || splitY.dragging ? "dragging" : ""}`}
        role="separator"
        aria-label="拖动调整对话与终端大小"
        title="拖动调整大小，双击恢复默认"
        tabIndex={0}
        onPointerDown={(event) => (narrow() ? splitY : split).onPointerDown(event)}
        onKeyDown={(event) => (narrow() ? splitY : split).onKeyDown(event)}
        onDoubleClick={() => (narrow() ? splitY : split).reset()}
      />

      <section className="agent-terminal">
        <header className="agent-terminal-head">
          <div className="term-dots">
            <span />
            <span />
            <span />
          </div>
          <div className="agent-terminal-title">
            <strong>kali@vuln-sandbox</strong>
            <span>{scan ? `${shortId(scan.id)} · ${scan.mode === "web" ? "web" : "source"}` : "zsh · 等待接入"}</span>
          </div>
          <span className={`agent-term-status ${running ? "live" : scan ? "connected" : ""}`}>
            <i />
            {running ? "执行中" : scan ? "已连接" : "待命"}
          </span>
        </header>

        <div className="agent-terminal-body" ref={terminalRef}>
          {!scan ? (
            <div className="term-empty">
              <p className="term-empty-line">
                <span className="term-prompt">{TERMINAL_PROMPT}</span> 等待任务…
                <span className="term-caret" />
              </p>
              <p className="term-empty-hint">
                在左侧发送目标网址并确认授权后，这里会实时回放 Agent 在沙箱内执行的命令与输出。
              </p>
            </div>
          ) : (
            <>
              <div className="term-line term-meta term-overview">
                <span># {scan.target_url || shortId(scan.id)}</span>
                <span>mode {scan.mode}</span>
                <span>status {scan.status}</span>
              </div>
              {terminalLines.map((step) => (
                <div key={step.id} className="term-block">
                  <div className="term-line term-cmd">
                    <span className="term-prompt">{TERMINAL_PROMPT}</span>
                    <span>{step.command}</span>
                  </div>
                  {step.output ? (
                    <pre className="term-out">{step.output.split("\n").slice(-40).join("\n")}</pre>
                  ) : null}
                  {!step.output && step.stderr ? (
                    <pre className="term-out term-err">{step.stderr.split("\n").slice(-40).join("\n")}</pre>
                  ) : null}
                  <div className="term-line term-meta">
                    <span className={step.exit_code === 0 ? "term-ok" : "term-bad"}>
                      {step.exit_code === 0 ? "✓" : "✕"} exit {step.exit_code ?? "-"}
                    </span>
                    <span>{step.duration_ms}ms</span>
                    <span>{step.tool}</span>
                  </div>
                </div>
              ))}
              {runningCommand ? (
                <div className="term-line term-cmd term-running">
                  <span className="term-prompt">{TERMINAL_PROMPT}</span>
                  <span>{runningCommand}</span>
                  <span className="term-caret" />
                </div>
              ) : null}
              {!terminalLines.length && !runningCommand ? (
                <div className="term-empty">
                  <p className="term-empty-line">
                    <span className="term-prompt">{TERMINAL_PROMPT}</span> 正在初始化沙箱…
                    <span className="term-caret" />
                  </p>
                  <p className="term-empty-hint">Agent 正在抓取页面快照并规划下一步。</p>
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
