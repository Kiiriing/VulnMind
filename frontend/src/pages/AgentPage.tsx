import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { api, ApiError } from "../api/client";
import type { ScanDetail } from "../api/types";
import { useAuth, useHealth, useToast } from "../lib/context";
import { prefersReducedMotion, useAccount } from "../lib/account";
import { translate } from "../lib/i18n";
import { useLayoutContext } from "../lib/layoutContext";
import { PointsInsufficientDialog } from "../components/PointsInsufficientDialog";
import { VhLogo } from "../components/VhLogo";
import { AgentHeader } from "../components/agent/AgentHeader";
import { AgentComposer } from "../components/agent/AgentComposer";
import { AgentThread } from "../components/agent/AgentThread";
import { TerminalDrawer } from "../components/agent/TerminalDrawer";
import { createUiBag } from "../lib/agent/ui";
import {
  buildTurns,
  visibleMessages,
  type AgentProfile,
} from "../lib/agent/model";
import {
  AGENT_SESSIONS_EVENT,
  DEFAULT_WEB_CATS,
  DEFAULT_WEB_STEPS,
  MAX_SNAPSHOT_MESSAGES,
  clearAgentSnapshot,
  commitAgentStore,
  isBlankSession,
  messagesActivitySignature,
  prepareAgentOwner,
  pruneSessions,
  readAgentSnapshot,
  readAgentStore,
  sessionTitle,
  uid,
  writeAgentSnapshot,
  type AgentMode,
  type AgentSession,
  type AgentSnapshot,
  type AgentStore,
  type Attachment,
  type Message,
  type PendingAuth,
} from "../lib/agent/session";

const MAX_UPLOAD_MB = 50;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const REPO_PATTERN =
  /https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|gitee\.com|bitbucket\.org)\/[\w.-]+\/[\w.-]+/i;
const WEB_CATS = ["recon", "web", "exploit", "builtin"];
const SOURCE_CATS = ["source", "builtin"];

function categoryLabel(cat: string): string {
  const key = `agent.category.${cat}`;
  const label = translate(key);
  return label === key ? cat : label;
}

function buildProfiles(): Record<AgentMode, AgentProfile[]> {
  const item = (
    mode: AgentMode,
    key: string,
    cats: string[],
    steps: number,
    hasTag = true,
  ): AgentProfile => ({
    key,
    name: translate(`agent.profile.${mode}.${key}.name`),
    tag: hasTag ? translate(`agent.profile.${mode}.${key}.tag`) : undefined,
    vendor: translate(`agent.profile.${mode}.${key}.vendor`),
    desc: translate(`agent.profile.${mode}.${key}.desc`),
    cats,
    steps,
  });
  return {
    web: [
      item("web", "auto", ["recon", "web", "builtin"], 12),
      item("web", "fast", ["recon", "builtin"], 6, false),
      item("web", "deep", ["recon", "web", "builtin"], 20),
      item("web", "exploit", ["recon", "web", "exploit", "builtin"], 16),
    ],
    source: [
      item("source", "auto", ["source", "builtin"], 12),
      item("source", "quick", ["source"], 6, false),
      item("source", "deep", ["source", "builtin"], 20),
    ],
  };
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

function isBlankSnapshot(snapshot: AgentSnapshot): boolean {
  return isBlankSession({ id: "live", title: "", updatedAt: 0, snapshot });
}

export default function AgentPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { t, language, overview, prefs } = useAccount();
  const [pointsOpen, setPointsOpen] = useState(false);
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const guest = !user;
  const { health } = useHealth();
  const sandbox = health?.sandbox;
  const sandboxReady = sandbox?.mode === "docker";
  const { setMobileTitle, setAgentBusy } = useLayoutContext();
  const outletContext = useOutletContext<{ fromWelcome?: boolean } | null>();
  const fromWelcome = Boolean(outletContext?.fromWelcome);
  const fromWelcomeRef = useRef(fromWelcome);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const flipFromRef = useRef<DOMRect | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const uiBagRef = useRef(createUiBag());
  const reduceMotion = prefersReducedMotion(prefs);

  // 从“新建审查”进入时忽略旧会话快照，直接开启一条新的挖掘会话。
  const [freshRequested] = useState(
    () => new URLSearchParams(window.location.search).get("new") === "1",
  );
  // 切换模块会卸载本组件，用 sessionStorage 快照恢复会话，避免挖掘进度被重置；访客不读取他人快照。
  const [initialStore] = useState<AgentStore | null>(() => {
    if (!user) return null;
    prepareAgentOwner(user.id);
    return readAgentStore();
  });
  const requestedSessionRef = useRef<string | null>(
    new URLSearchParams(window.location.search).get("session"),
  );
  const initialRecord = initialStore
    ? requestedSessionRef.current
      ? initialStore.sessions.find((item) => item.id === requestedSessionRef.current)
      : initialStore.currentId
        ? initialStore.sessions.find((item) => item.id === initialStore.currentId)
        : undefined
    : undefined;
  const [initialSession] = useState<{ id: string; snapshot: AgentSnapshot | null }>(() => {
    if (!user || freshRequested) return { id: uid(), snapshot: null };
    const live = readAgentSnapshot();
    // 历史快照不含输入草稿，仅在实时快照确认属于同一会话时补齐。
    if (initialRecord) {
      const liveMatches = Boolean(
        live &&
          (live.sessionId === initialRecord.id ||
            (!live.sessionId &&
              !requestedSessionRef.current &&
              initialRecord.id === initialStore?.currentId)),
      );
      return {
        id: initialRecord.id,
        snapshot: { ...initialRecord.snapshot, input: liveMatches ? (live?.input ?? "") : "" },
      };
    }
    // 无有效历史记录时，只有能确认为空白新会话才恢复未发送草稿。
    if (
      live?.sessionId &&
      !requestedSessionRef.current &&
      (!initialStore || initialStore.currentId === "") &&
      isBlankSnapshot(live)
    ) {
      return { id: live.sessionId, snapshot: live };
    }
    return { id: uid(), snapshot: null };
  });
  const [sessionId, setSessionId] = useState(initialSession.id);
  const lastActivitySigRef = useRef(
    messagesActivitySignature(initialSession.snapshot?.messages ?? []),
  );
  const saveWarnedRef = useRef(false);
  const [currentCustomTitle, setCurrentCustomTitle] = useState<string | null>(
    initialRecord?.customTitle ?? null,
  );
  const sessionStateRef = useRef<{ sessionId: string; nonBlank: boolean }>({
    sessionId: initialSession.id,
    nonBlank: false,
  });
  const [messages, setMessages] = useState<Message[]>(initialSession.snapshot?.messages ?? []);
  const [input, setInput] = useState(initialSession.snapshot?.input ?? "");
  const [authChecked, setAuthChecked] = useState(initialSession.snapshot?.authChecked ?? false);
  const [pendingAuth, setPendingAuth] = useState<PendingAuth | null>(
    initialSession.snapshot?.pendingAuth ?? null,
  );
  const [attachment, setAttachment] = useState<Attachment | null>(
    initialSession.snapshot?.attachment ?? null,
  );
  const [openPanel, setOpenPanel] = useState<string | null>(null);
  const [terminalScanId, setTerminalScanId] = useState<string | null>(null);
  const [draftBackup, setDraftBackup] = useState<{ text: string; attachment: Attachment | null } | null>(null);
  const [stopRequestedFor, setStopRequestedFor] = useState<string | null>(null);
  const [focusChange, setFocusChange] = useState<{ turnId: string | null; signal: number }>({
    turnId: null,
    signal: 0,
  });

  const [profileKey, setProfileKey] = useState(initialSession.snapshot?.profileKey ?? "auto");
  const [cats, setCats] = useState<string[]>(initialSession.snapshot?.cats ?? DEFAULT_WEB_CATS);
  const [maxSteps, setMaxSteps] = useState(initialSession.snapshot?.maxSteps ?? DEFAULT_WEB_STEPS);

  const [activeScanId, setActiveScanId] = useState<string | null>(() => {
    if (!user || freshRequested) return null;
    const target = new URLSearchParams(window.location.search).get("scan");
    if (target && /^[0-9a-f]{16,32}$/i.test(target)) return target;
    return initialSession.snapshot?.activeScanId ?? null;
  });
  const [searchParams, setParams] = useSearchParams();

  useEffect(() => {
    if (!user) return;
    const target = searchParams.get("scan");
    if (target && /^[0-9a-f]{16,32}$/i.test(target)) setActiveScanId(target);
  }, [searchParams, user]);

  // 侧边栏「最近对话」通过 ?session= 指定目标会话；失效参数清理后保留当前状态。
  useEffect(() => {
    if (!user) return;
    const requested = searchParams.get("session");
    if (!requested) return;
    if (requested !== sessionId) {
      const record = readAgentStore()?.sessions.find((item) => item.id === requested);
      if (record) {
        applySession(record);
        return;
      }
      toast.push(t("nav.recent.missing"), "error");
    }
    const next = new URLSearchParams(searchParams);
    next.delete("session");
    setParams(next, { replace: true });
    // applySession 已在上方使用最新状态完成切换
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, user]);

  // 监听侧栏改名与删除：同步标题，当前会话被删除时进入空白新会话。
  useEffect(() => {
    if (!user) return;
    const onStoreChange = () => {
      const store = readAgentStore();
      const state = sessionStateRef.current;
      const record = store?.sessions.find((item) => item.id === state.sessionId);
      if (state.nonBlank && !record) {
        clearAgentSnapshot();
        startBlankSession();
        return;
      }
      if (record) setCurrentCustomTitle(record.customTitle ?? null);
    };
    window.addEventListener(AGENT_SESSIONS_EVENT, onStoreChange);
    return () => window.removeEventListener(AGENT_SESSIONS_EVENT, onStoreChange);
    // startBlankSession 在组件内以最新状态执行切换
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // 一次性创建会话参数用完即清理，避免刷新后再次强制开启新会话。
  useEffect(() => {
    if (!freshRequested) return;
    const next = new URLSearchParams(window.location.search);
    next.delete("new");
    setParams(next, { replace: true });
    // 仅在首次挂载时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 快照恢复了任务但 URL 缺少 scan 参数时补回去，刷新后仍能定位任务。
  useEffect(() => {
    // 访客不自动改写地址栏；从欢迎页原地切入时也保持地址栏逐字不变。
    if (guest || fromWelcomeRef.current) return;
    if (!activeScanId) return;
    if (new URLSearchParams(window.location.search).get("scan") === activeScanId) return;
    const next = new URLSearchParams(window.location.search);
    next.set("scan", activeScanId);
    setParams(next, { replace: true });
    // 仅在首次挂载时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 从欢迎页切入后把焦点交给工作台容器，避免手机自动唤起输入法。
  useEffect(() => {
    if (!fromWelcome) return;
    pageRef.current?.focus({ preventScroll: true });
  }, [fromWelcome]);

  useEffect(() => {
    if (guest) return;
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
    writeAgentSnapshot(snapshot, sessionId);
  }, [guest, sessionId, messages, activeScanId, attachment, profileKey, cats, maxSteps, input, pendingAuth, authChecked]);

  // 记录列表用于确认旧会话的关联任务是否仍在进行，避免容量整理误删进行中的对话。
  // 空历史首次进入时不请求，等出现会话或首条消息后再补读，减少首屏 GET。
  const [hasStoredSessions] = useState(() =>
    (readAgentStore()?.sessions ?? []).some((item) => !isBlankSession(item)),
  );
  const sessionScans = useQuery({
    queryKey: ["scans", "session-status", user?.id ?? ""],
    queryFn: () => api.scans.list({ limit: 200 }),
    enabled:
      Boolean(user) &&
      (hasStoredSessions || messages.length > 0 || Boolean(activeScanId)),
    staleTime: 30_000,
  });

  // 把当前会话合并进最近对话：保留自定义名称与置顶，只有新消息才推进活动时间。
  useEffect(() => {
    if (!user) return;
    const snapshot: AgentSnapshot = {
      messages: messages.slice(-MAX_SNAPSHOT_MESSAGES),
      activeScanId,
      attachment,
      profileKey,
      cats,
      maxSteps,
      input: "",
      pendingAuth,
      authChecked,
    };
    const signature = messagesActivitySignature(snapshot.messages);
    const store = readAgentStore();
    const existing = store?.sessions.find((item) => item.id === sessionId);
    const record: AgentSession = {
      id: sessionId,
      title: existing?.title || sessionTitle(messages),
      customTitle: existing?.customTitle ?? null,
      pinnedAt: existing?.pinnedAt ?? null,
      updatedAt:
        signature !== lastActivitySigRef.current || !existing ? Date.now() : existing.updatedAt,
      snapshot,
    };
    if (isBlankSession(record)) {
      // 空白新会话不进入列表，并清空当前历史指针，避免高亮旧记录。
      if (store && store.currentId !== "") {
        const saved = commitAgentStore({ ...store, currentId: "" });
        if (!saved && !saveWarnedRef.current) {
          saveWarnedRef.current = true;
          toast.push(t("nav.recent.autosave_failed"), "error");
        }
      }
      return;
    }
    const others = (store?.sessions ?? []).filter((item) => item.id !== sessionId);
    const isNew = !existing;
    let sessions = [record, ...others];
    if (isNew) {
      const catalog = sessionScans.data;
      const statusById = new Map<string, string>();
      for (const item of catalog ?? []) statusById.set(item.id, item.status);
      const protectIds: string[] = [];
      for (const item of others) {
        const scanId = item.snapshot.activeScanId;
        if (!scanId || item.snapshot.pendingAuth) continue;
        if (!catalog) {
          // 状态尚未恢复时暂缓淘汰，等目录加载后再允许参与整理。
          protectIds.push(item.id);
          continue;
        }
        const status = statusById.get(scanId);
        if (status === "running" || status === "queued") protectIds.push(item.id);
      }
      sessions = pruneSessions(sessions, { currentId: sessionId, protectIds });
    }
    const saved = commitAgentStore({
      currentId: sessionId,
      sessions,
      revision: store?.revision ?? 0,
    });
    lastActivitySigRef.current = signature;
    if (saved) {
      saveWarnedRef.current = false;
    } else if (!saveWarnedRef.current) {
      saveWarnedRef.current = true;
      toast.push(t("nav.recent.autosave_failed"), "error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, messages, activeScanId, attachment, profileKey, cats, maxSteps, pendingAuth, authChecked, sessionId, sessionScans.data]);

  const mode: AgentMode = attachment ? "source" : "web";
  // 语言切换时重建预设名称与描述。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const profiles = useMemo(() => buildProfiles()[mode], [mode, language]);
  const modeCats = mode === "source" ? SOURCE_CATS : WEB_CATS;

  const detail = useQuery({
    queryKey: ["scan", activeScanId ?? "none"],
    queryFn: () => api.scans.get(activeScanId as string),
    enabled: Boolean(activeScanId) && Boolean(user),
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
    enabled: Boolean(user),
    staleTime: 5 * 60 * 1000,
  });

  const toolLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const tool of toolsQuery.data ?? []) {
      map[tool.name] = tool.display_name || tool.name;
    }
    return map;
  }, [toolsQuery.data]);

  // 仅在 web/source 模式真正切换时套用预设，避免挂载时覆盖快照恢复的策略。
  const prevMode = useRef<AgentMode>(mode);
  useEffect(() => {
    if (prevMode.current === mode) return;
    prevMode.current = mode;
    const preset = buildProfiles()[mode][0];
    setProfileKey(preset.key);
    setCats(preset.cats);
    setMaxSteps(preset.steps);
  }, [mode]);

  const uploadSource = useMutation({
    mutationFn: (file: File) => api.sources.upload(file),
    onSuccess: (data) => {
      setAttachment({ id: data.id, filename: data.filename, file_count: data.file_count });
      toast.push(t("agent.toast.files_indexed", { filename: data.filename, count: data.file_count }), "success");
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  const selectFile = (picked: File) => {
    if (!picked) return;
    if (!/\.zip$/i.test(picked.name)) {
      toast.push(t("agent.toast.zip_only"), "error");
      return;
    }
    if (picked.size > MAX_UPLOAD_BYTES) {
      toast.push(t("agent.toast.too_large", { mb: MAX_UPLOAD_MB }), "error");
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
      setDraftBackup(null);
      setMessages((current) => [
        ...current.map((item) =>
          item.kind === "auth" ? { ...item, kind: undefined, text: t("agent.auth_confirmed") } : item,
        ),
        {
          id: uid(),
          role: "assistant",
          scanId: created.id,
          text: t(payload.sourceId ? "agent.start.source" : "agent.start.web"),
        },
      ]);
      setPendingAuth(null);
      setAuthChecked(false);
      setAttachment(null);
      setActiveScanId(created.id);
      setParams({ scan: created.id }, { replace: true });
      setOpenPanel(null);
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
      toast.push(t("agent.toast.created", { target: payload.url || payload.sourceName || "" }), "success");
    },
    onError: (err: Error) => {
      if (err instanceof ApiError && err.status === 402) {
        // 积分不足时保留授权卡片，用户签到或切换个人 API 后可直接再次提交。
        setPointsOpen(true);
        return;
      }
      setMessages((current) => [
        ...current.filter((item) => item.kind !== "auth"),
        {
          id: uid(),
          role: "assistant",
          kind: "error",
          text: t("agent.error.create", { error: err.message }),
        },
      ]);
      setPendingAuth(null);
    },
  });

  const cancelScan = useMutation({
    mutationFn: (scanId: string) => api.scans.cancel(scanId),
    onSuccess: (_, scanId) => {
      toast.push(t("agent.toast.cancel_requested"), "info");
      queryClient.invalidateQueries({ queryKey: ["scan", scanId] });
      queryClient.invalidateQueries({ queryKey: ["scans"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err: Error) => {
      setStopRequestedFor(null);
      toast.push(err.message, "error");
    },
  });

  const stoppingState = cancelScan.isPending || (Boolean(activeScanId) && stopRequestedFor === activeScanId);
  const stopScan = () => {
    if (!activeScanId || stoppingState) return;
    setStopRequestedFor(activeScanId);
    cancelScan.mutate(activeScanId);
  };

  const announced = useRef<Set<string>>(new Set());

  useEffect(() => {
    const data = detail.data;
    if (!data) return;
    if (data.status === "completed" || data.status === "failed" || data.status === "cancelled") {
      if (stopRequestedFor === data.id) setStopRequestedFor(null);
    }
    if (!["completed", "failed", "cancelled"].includes(data.status)) return;
    const key = `${data.id}:${data.status}`;
    if (announced.current.has(key)) return;
    announced.current.add(key);
    setMessages((current) => {
      // 重挂载后快照里已有该任务的终态消息，避免重复追加。
      if (
        current.some(
          (item) =>
            item.scanId === data.id &&
            (item.kind === "done" || item.kind === "error" || item.kind === "cancelled"),
        )
      ) {
        return current;
      }
      if (data.status === "completed") {
        const coverage = (data.coverage ?? {}) as Record<string, unknown>;
        const totalSteps = Number(coverage["步骤总数"] ?? 0);
        const completedSteps = Number(coverage["明确完成步骤"] ?? 0);
        const undetermined = totalSteps > 0 && completedSteps === 0;
        return [
          ...current,
          {
            id: uid(),
            role: "assistant",
            kind: "done",
            scanId: data.id,
            findingCount: data.finding_count,
            summary: data.summary || "",
            text: undetermined
              ? t("agent.done.indeterminate", {
                  summary: data.summary ? `\n\n${data.summary}` : "",
                })
              : t("agent.done.summary", {
                  count: data.finding_count,
                  summary: data.summary ? `\n\n${data.summary}` : "",
                }),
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
            text: t("agent.done.failed", {
              reason: data.error || data.stopped_reason || t("agent.unknown_reason"),
            }),
          },
        ];
      }
      return [
        ...current,
        { id: uid(), role: "assistant", kind: "cancelled", scanId: data.id, text: t("agent.cancelled") },
      ];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);

  const activePreset =
    profileKey === "custom"
      ? undefined
      : profiles.find((item) => item.key === profileKey) ??
        profiles.find((item) => item.steps === maxSteps && sameCats(item.cats, cats));
  const activeKey = activePreset?.key ?? "custom";
  const activeName = activePreset?.name ?? t("agent.custom_name");
  const activeDesc = activePreset?.desc ?? t("agent.custom_desc");

  const categoryItems = modeCats
    .map((cat) => ({
      key: cat,
      label: categoryLabel(cat),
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

  const applyCustom = () => setProfileKey("custom");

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

  const requireLogin = () => {
    navigate("/login", { state: { from: location.pathname + location.search } });
  };

  // 访客状态：点击任意按钮或输入控件都先引导登录，不在未登录时发起操作。
  const handleGuestClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!guest) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const interactive = target.closest<HTMLElement>(
      'button, a[href], input, textarea, select, label, [role="button"], [role="option"], [role="menuitem"], [role="switch"], [role="combobox"], [contenteditable="true"]',
    );
    if (!interactive) return;
    if (interactive.matches(":disabled")) return;
    event.preventDefault();
    event.stopPropagation();
    requireLogin();
  };

  const turns = useMemo(() => buildTurns(messages), [messages]);
  const realMessages = useMemo(() => visibleMessages(messages), [messages]);
  const startMode = realMessages.length === 0 && !activeScanId && !pendingAuth;
  sessionStateRef.current = { sessionId, nonBlank: !startMode };
  const autoHeaderTitle = realMessages.some((item) => item.role === "user")
    ? sessionTitle(messages)
    : t("nav.agent");
  const headerTitle = currentCustomTitle?.trim() || autoHeaderTitle;

  useEffect(() => {
    if (!setMobileTitle) return;
    setMobileTitle(headerTitle);
    return () => setMobileTitle(null);
  }, [headerTitle, setMobileTitle]);

  const agentBusyNow = running || createScan.isPending || uploadSource.isPending || stoppingState;
  useEffect(() => {
    if (!setAgentBusy) return;
    setAgentBusy({ sessionId, busy: agentBusyNow });
  }, [setAgentBusy, sessionId, agentBusyNow]);
  useEffect(() => {
    if (!setAgentBusy) return;
    return () => setAgentBusy(null);
  }, [setAgentBusy]);

  const focusComposer = () => {
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleQuickAction = (action: "structure" | "explain" | "changes") => {
    if (guest) {
      requireLogin();
      return;
    }
    if (action === "structure") {
      setInput(t("agent.quick.structure_prompt"));
      focusComposer();
      return;
    }
    if (action === "explain") {
      setInput(t("agent.quick.explain_prompt"));
      focusComposer();
      return;
    }
    const target = [...turns]
      .reverse()
      .find((turn) => turn.scanId && turn.assistants.some((item) => item.kind === "done"));
    if (!target) {
      toast.push(t("agent.quick.changes_none"), "info");
      return;
    }
    setFocusChange((prev) => ({ turnId: target.id, signal: prev.signal + 1 }));
  };

  const send = () => {
    if (guest) {
      requireLogin();
      return;
    }
    if (running) {
      toast.push(t("agent.toast.running_busy"), "info");
      return;
    }
    if (uploadSource.isPending || createScan.isPending) return;
    const text = input.trim();
    if (!text && !attachment) return;
    const bundle = attachment;
    if (startMode && dockRef.current) {
      flipFromRef.current = dockRef.current.getBoundingClientRect();
    }
    setDraftBackup({ text, attachment: bundle });
    setOpenPanel(null);
    setInput("");
    setMessages((current) => [
      ...current,
      {
        id: uid(),
        role: "user",
        text: text || t("agent.msg.source_uploaded", { filename: bundle?.filename ?? "" }),
      },
    ]);

    if (bundle) {
      const msgId = uid();
      setAuthChecked(false);
      setPendingAuth({
        msgId,
        url: "",
        objective: text || t("agent.msg.source_objective", { filename: bundle.filename }),
        sourceId: bundle.id,
        sourceName: bundle.filename,
      });
      setMessages((current) => [
        ...current,
        {
          id: msgId,
          role: "assistant",
          kind: "auth",
          text: t("agent.msg.source_intro", {
            filename: bundle.filename,
            count: bundle.file_count,
            profile: activeName,
            steps: maxSteps,
          }),
        },
      ]);
      return;
    }

    if (REPO_PATTERN.test(text)) {
      setMessages((current) => [
        ...current,
        { id: uid(), role: "assistant", text: t("agent.msg.repo_unsupported") },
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
          text: t(running ? "agent.msg.running_hint" : "agent.msg.need_url"),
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
        text: t("agent.msg.web_auth_draft", {
          profile: activeName,
          steps: maxSteps,
          target,
          tools: selectedToolCount || t("agent.msg.configured_tools"),
        }),
      },
    ]);
  };

  const startAuthorized = () => {
    if (!pendingAuth || !authChecked) return;
    // 内置模型余额为 0 时先提示积分不足，不自动切换模型来源。
    if (overview?.model.effective_source === "builtin" && overview.points.balance <= 0) {
      setPointsOpen(true);
      return;
    }
    createScan.mutate({
      url: pendingAuth.url,
      objective: pendingAuth.objective,
      sourceId: pendingAuth.sourceId,
      sourceName: pendingAuth.sourceName,
      options: buildOptions(),
    });
  };

  const cancelAuth = (msgId: string) => {
    setMessages((current) =>
      current.map((msg) =>
        msg.id === msgId ? { ...msg, kind: undefined, text: t("agent.auth.cancelled") } : msg,
      ),
    );
    setPendingAuth(null);
    setAuthChecked(false);
  };

  const restoreDraft = () => {
    if (!draftBackup) return;
    setInput(draftBackup.text);
    if (draftBackup.attachment) setAttachment(draftBackup.attachment);
    setDraftBackup(null);
    setOpenPanel(null);
    focusComposer();
  };

  const applySession = (record: AgentSession) => {
    setSessionId(record.id);
    lastActivitySigRef.current = messagesActivitySignature(record.snapshot.messages);
    saveWarnedRef.current = false;
    setCurrentCustomTitle(record.customTitle ?? null);
    setMessages(record.snapshot.messages);
    setActiveScanId(record.snapshot.activeScanId);
    setAttachment(record.snapshot.attachment);
    setProfileKey(record.snapshot.profileKey);
    setCats(record.snapshot.cats);
    setMaxSteps(record.snapshot.maxSteps);
    setPendingAuth(record.snapshot.pendingAuth);
    setAuthChecked(record.snapshot.authChecked);
    setInput("");
    setOpenPanel(null);
    setTerminalScanId(null);
    setDraftBackup(null);
    setStopRequestedFor(null);
    setFocusChange({ turnId: null, signal: 0 });
    const next = new URLSearchParams(window.location.search);
    next.delete("session");
    if (record.snapshot.activeScanId) next.set("scan", record.snapshot.activeScanId);
    else next.delete("scan");
    setParams(next, { replace: true });
  };

  const startBlankSession = () => {
    const nextId = uid();
    setSessionId(nextId);
    lastActivitySigRef.current = "";
    saveWarnedRef.current = false;
    setCurrentCustomTitle(null);
    setMessages([]);
    setActiveScanId(null);
    setParams({}, { replace: true });
    setPendingAuth(null);
    setAuthChecked(false);
    setAttachment(null);
    setInput("");
    setOpenPanel(null);
    setTerminalScanId(null);
    setDraftBackup(null);
    setStopRequestedFor(null);
    setFocusChange({ turnId: null, signal: 0 });
    return nextId;
  };

  const resetSession = () => {
    if (running) return;
    startBlankSession();
  };

  const openTerminal = (scanId: string) => {
    setOpenPanel(null);
    setTerminalScanId(scanId);
  };

  const envState: "checking" | "ready" | "busy" | "fallback" = running
    ? "busy"
    : !sandbox
      ? "checking"
      : sandboxReady
        ? "ready"
        : "fallback";
  const envText = running
    ? t("agent.sandbox.running", { progress: scan?.progress ?? 0 })
    : !sandbox
      ? t("agent.header.env_checking")
      : sandboxReady
        ? t("agent.header.env_ready")
        : t("agent.sandbox.none");

  const showQuickActions = !input.trim() && !attachment && !uploadSource.isPending && openPanel === null;
  const canRestoreDraft = Boolean(draftBackup) && !input.trim() && !attachment && !pendingAuth;

  const { contextSafe } = useGSAP({ scope: pageRef });

  // 初始输入框进入底部：按布局前后真实位置计算位移，结束后清理变换。
  useLayoutEffect(() => {
    const from = flipFromRef.current;
    if (!from) return;
    flipFromRef.current = null;
    const dock = dockRef.current;
    if (!dock || reduceMotion) return;
    const to = dock.getBoundingClientRect();
    const deltaY = from.top - to.top;
    if (Math.abs(deltaY) < 1) return;
    contextSafe(() => {
      gsap.fromTo(
        dock,
        { y: deltaY },
        { y: 0, duration: 0.26, ease: "power3.out", clearProps: "transform" },
      );
    })();
  }, [messages.length, reduceMotion, contextSafe]);

  return (
    <div
      className={`aw-page${fromWelcome ? " agent-page--enter" : ""}`}
      ref={pageRef}
      tabIndex={-1}
      onClickCapture={handleGuestClickCapture}
    >
      <AgentHeader
        envState={envState}
        envText={envText}
        running={running}
        openPanel={openPanel}
        onOpenPanel={(panel) => setOpenPanel((current) => (current === panel ? null : panel))}
        onClosePanel={() => setOpenPanel(null)}
        onNewSession={resetSession}
        terminalEnabled={Boolean(activeScanId)}
        onOpenTerminal={() => {
          if (activeScanId) openTerminal(activeScanId);
        }}
      />

      <div className={`aw-body${startMode ? " aw-body--start" : ""}`}>
        {startMode ? (
          <div className="aw-start">
            <VhLogo className="aw-start-logo" />
            <h1 className="aw-start-title">{t("agent.start.title")}</h1>
          </div>
        ) : null}

        <AgentThread
          messages={messages}
          sessionId={sessionId}
          activeScanId={activeScanId}
          activeDetail={scan}
          activeLoading={detail.isLoading}
          activeError={detail.error}
          running={running}
          toolLabels={toolLabels}
          pendingAuth={pendingAuth}
          authChecked={authChecked}
          creating={createScan.isPending}
          onAuthCheck={setAuthChecked}
          onStartAuthorized={startAuthorized}
          onCancelAuth={cancelAuth}
          onOpenTerminal={openTerminal}
          canRestoreDraft={canRestoreDraft}
          onRestoreDraft={restoreDraft}
          ui={uiBagRef.current}
          focusChangeTurnId={focusChange.turnId}
          focusChangeSignal={focusChange.signal}
        />

        <div className="aw-dock" ref={dockRef}>
          <AgentComposer
            mode={startMode ? "start" : "dock"}
            input={input}
            onInputChange={setInput}
            textareaRef={textareaRef}
            onSubmit={send}
            onStop={stopScan}
            running={running}
            stopping={stoppingState}
            submitting={createScan.isPending}
            uploadPending={uploadSource.isPending}
            attachment={attachment}
            onSelectFile={selectFile}
            onRemoveAttachment={() => setAttachment(null)}
            agentMode={mode}
            profiles={profiles}
            activeKey={activeKey}
            activeName={activeName}
            activeDesc={activeDesc}
            selectedToolCount={selectedToolCount}
            maxSteps={maxSteps}
            cats={cats}
            categoryItems={categoryItems}
            onApplyProfile={applyProfile}
            onApplyCustom={applyCustom}
            onToggleCategory={toggleCategory}
            onChangeSteps={changeSteps}
            openPanel={openPanel}
            setOpenPanel={setOpenPanel}
            scan={scan}
            showQuickActions={showQuickActions}
            onQuickAction={handleQuickAction}
          />
        </div>
      </div>

      <TerminalDrawer
        open={Boolean(terminalScanId)}
        scanId={terminalScanId}
        onClose={() => setTerminalScanId(null)}
        toolLabels={toolLabels}
      />
      <PointsInsufficientDialog open={pointsOpen} onClose={() => setPointsOpen(false)} />
    </div>
  );
}
