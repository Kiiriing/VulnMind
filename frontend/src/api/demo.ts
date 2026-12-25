import type {
  AccountOverview,
  AccountPreferences,
  AnnouncementAdmin,
  AnnouncementItem,
  CheckinResult,
  FeedbackAdminItem,
  FeedbackItem,
  Finding,
  FindingDetail,
  HealthInfo,
  NotificationSummary,
  Overview,
  PetInteractionResult,
  PetSnapshot,
  PointsGrantPage,
  PointsLedgerPage,
  ProviderSettings,
  Scan,
  ScanDetail,
  SourceDetail,
  SourceFileContent,
  SourceVersion,
  ToolInfo,
  UsageActivity,
  UsageRecord,
  UsageRecords,
  UsageSummary,
  User,
  Verification,
  PatchBrief,
  PatchDetail,
} from "./types";

export interface DemoResponse {
  hit: boolean;
  data?: unknown;
}

const DEMO_USER: User = {
  id: "builtin-admin",
  email: "admin@vulnhunter.local",
  name: "管理员",
  avatar: "",
  tier: "pro",
  is_admin: true,
};

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const dayKey = (offsetDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

function clone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

const preferences: AccountPreferences = {
  language: "zh",
  theme: "",
  pet_visible: true,
  pet_interactive: true,
  reduce_motion: false,
  restore_last_page: true,
  notify_system: true,
  notify_feedback: true,
};

const modelState = {
  effective_source: "builtin" as "builtin" | "personal" | "none",
  configured: true,
  label: "内置模型 · VulnHunter Pro",
  reason: "静态演示环境使用内置演示模型",
  builtin_model_id: "model-demo-pro" as string | null,
  builtin_model_name: "VulnHunter Pro",
  personal_configured: false,
  personal_model: "",
};

const platformModels = [
  {
    id: "model-demo-lite",
    display_name: "DeepSeek V3",
    model_id: "deepseek-chat",
    min_tier: "free" as const,
    tier_label: "免费版",
    locked: false,
    description: "演示模型：适合日常安全审查、代码理解与基础补丁生成。",
    points_per_1k: 0.5,
  },
  {
    id: "model-demo-pro",
    display_name: "VulnHunter Pro",
    model_id: "vulnhunter-pro",
    min_tier: "plus" as const,
    tier_label: "Plus",
    locked: false,
    description: "演示模型：擅长复杂漏洞链分析、越权逻辑推演与修复方案审查。",
    points_per_1k: 1.2,
  },
];

let adminModels: (typeof platformModels[number] & {
  base_url: string;
  api_key_masked: string;
  api_key_set: boolean;
  enabled: boolean;
  is_locked?: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
})[] = [
  {
    ...platformModels[0],
    base_url: "https://api.demo.vulnhunter.local/v1",
    api_key_masked: "sk-****-demo",
    api_key_set: true,
    enabled: true,
    is_locked: true,
    sort_order: 10,
    created_at: ago(60 * 24 * 30),
    updated_at: ago(60 * 24 * 3),
  },
  {
    ...platformModels[1],
    base_url: "https://api.demo.vulnhunter.local/v1",
    api_key_masked: "sk-****-pro-demo",
    api_key_set: true,
    enabled: true,
    is_locked: false,
    sort_order: 20,
    created_at: ago(60 * 24 * 20),
    updated_at: ago(60 * 24 * 2),
  },
];

const dailyReward = 10;
const pointsState = {
  balance: 85,
  checked_in_today: false,
};

const ledgerItems = [
  {
    id: "ledger-1",
    delta: -12,
    balance_after: 85,
    reason: "builtin_usage",
    ref_id: "scan-demo-web-1",
    model: "VulnHunter Pro",
    note: "内置模型调用 · 演示用量",
    tokens_in: 4210,
    tokens_out: 1380,
    created_at: ago(32),
  },
  {
    id: "ledger-2",
    delta: 10,
    balance_after: 97,
    reason: "checkin",
    ref_id: `checkin:${dayKey(1)}`,
    model: "",
    note: "每日签到",
    tokens_in: 0,
    tokens_out: 0,
    created_at: ago(60 * 24),
  },
  {
    id: "ledger-3",
    delta: 75,
    balance_after: 87,
    reason: "signup_bonus",
    ref_id: "signup:demo-admin",
    model: "",
    note: "新用户注册赠送",
    tokens_in: 0,
    tokens_out: 0,
    created_at: ago(60 * 24 * 5),
  },
];

const grantItems = [
  {
    id: "grant-1",
    reason: "signup_bonus",
    amount: 75,
    remaining: 75,
    status: "active",
    ref_id: "signup:demo-admin",
    note: "新用户注册赠送",
    granted_at: ago(60 * 24 * 5),
    expires_at: ago(-60 * 24 * 25),
    expired_at: null as string | null,
  },
  {
    id: "grant-2",
    reason: "checkin",
    amount: 10,
    remaining: 10,
    status: "active",
    ref_id: `checkin:${dayKey(1)}`,
    note: "每日签到",
    granted_at: ago(60 * 24),
    expires_at: ago(-60 * 24 * 30),
    expired_at: null as string | null,
  },
];

const petState: PetSnapshot = {
  nickname: "Pip",
  revision: 1,
  affinity: 168,
  level: 4,
  next_threshold: 260,
  today: {
    day: dayKey(),
    checked_in: false,
    first_interaction: false,
    used: { pet: 0, feed: 0, play: 0 },
    earned: 0,
  },
  preferences: {
    speech_enabled: true,
    message_enabled: true,
    rest_enabled: true,
    roam_enabled: true,
  },
  equipment: {
    head: "none",
    neck: "red_scarf",
    plumage: "default",
    effect: "none",
  },
  unlocked: ["red_scarf", "brand_bandana", "headphones"],
};

const announcementsAdmin: AnnouncementAdmin[] = [
  {
    id: "ann-1",
    title: "VulnHunter AI 静态体验版上线",
    body: "当前页面为公开静态体验链接，所有数据均为内置演示数据，用于展示工作台、审查任务、源码、补丁、验证与个人中心等界面。",
    status: "published",
    created_by: "builtin-admin",
    created_at: ago(60 * 24 * 2),
    updated_at: ago(60 * 24 * 2),
    published_at: ago(60 * 24 * 2),
  },
  {
    id: "ann-2",
    title: "演示环境使用说明",
    body: "在静态演示中，你可以体验登录、宠物互动、积分签到、审查报告查看、补丁 Diff 预览、验证记录以及管理后台界面；数据不会保存到服务器。",
    status: "published",
    created_by: "builtin-admin",
    created_at: ago(60 * 24),
    updated_at: ago(60 * 24),
    published_at: ago(60 * 24),
  },
  {
    id: "ann-3",
    title: "下一版本更新预告（草稿）",
    body: "计划增加更多演示审查模板与团队协作看板。",
    status: "draft",
    created_by: "builtin-admin",
    created_at: ago(300),
    updated_at: ago(300),
    published_at: null,
  },
];

const readAnnouncementIds = new Set<string>();

const feedbackAdmin: FeedbackAdminItem[] = [
  {
    id: "fb-demo-1",
    owner_id: "builtin-admin",
    owner_email: "admin@vulnhunter.local",
    owner_name: "管理员",
    kind: "suggestion",
    title: "希望增加更多扫描演示数据",
    body: "建议在静态体验页中展示更多审查任务和报告示例，方便向团队演示完整流程。",
    page_path: "/workspace",
    status: "in_progress",
    created_at: ago(60 * 24),
    updated_at: ago(45),
    unread: true,
    replies: [
      {
        id: "reply-demo-1",
        author_id: "builtin-admin",
        author_role: "admin",
        body: "已收到建议，演示数据已补充多个审查任务、漏洞发现和补丁示例。",
        created_at: ago(45),
      },
    ],
  },
  {
    id: "fb-demo-2",
    owner_id: "builtin-admin",
    owner_email: "admin@vulnhunter.local",
    owner_name: "管理员",
    kind: "bug",
    title: "移动端侧边栏字体偏小",
    body: "在手机宽度下侧边栏说明文字略小，希望后续优化。",
    page_path: "/settings",
    status: "resolved",
    created_at: ago(60 * 24 * 3),
    updated_at: ago(60 * 24 * 2),
    unread: false,
    replies: [],
  },
];

const sourceVersions: SourceDetail[] = [
  {
    id: "src-demo-1",
    project_id: "project-demo-shop",
    filename: "demo-shop-api.zip",
    sha256: "a3f9d7c1e5b2486a90f4c2d8e1b7a6c3d9e0f4b2a8c6d1e3f5a7b9c0d2e4f6a8",
    size_bytes: 18_432,
    file_count: 3,
    total_bytes: 18_432,
    languages: { Python: 100 },
    skipped: [],
    created_at: ago(60 * 24 * 2),
    files: [
      { path: "src/app.py", size: 3120, language: "Python" },
      { path: "src/routes/orders.py", size: 8640, language: "Python" },
      { path: "src/security/auth.py", size: 6672, language: "Python" },
    ],
  },
  {
    id: "src-demo-2",
    project_id: "project-demo-web",
    filename: "demo-web-frontend.zip",
    sha256: "7c1e5a9b3d2f4860a1c3e5d7b9f20468ace013579bdf2468ca13579bdf02468a",
    size_bytes: 42_900,
    file_count: 2,
    total_bytes: 42_900,
    languages: { TypeScript: 100 },
    skipped: [],
    created_at: ago(60 * 24 * 4),
    files: [
      { path: "src/api/orders.ts", size: 21_450, language: "TypeScript" },
      { path: "src/pages/Checkout.tsx", size: 21_450, language: "TypeScript" },
    ],
  },
];

const sourceContents: Record<string, string[]> = {
  "src/routes/orders.py": [
    "from fastapi import APIRouter, Request",
    "from sqlalchemy import text",
    "",
    "router = APIRouter(prefix=\"/api/orders\", tags=[\"orders\"])",
    "",
    "",
    "@router.get(\"\")",
    "def list_orders(request: Request, order_id: str = \"\"):",
    "    # 演示代码：故意展示存在风险的字符串拼接写法",
    "    query = f\"SELECT id, user_id, total, address FROM orders WHERE id = '{order_id}'\"",
    "    rows = request.state.db.execute(text(query)).fetchall()",
    "    return [dict(row._mapping) for row in rows]",
    "",
    "",
    "@router.get(\"/{order_id}\")",
    "def get_order(order_id: str, request: Request):",
    "    row = request.state.db.execute(",
    "        text(\"SELECT * FROM orders WHERE id = :id\"),",
    "        {\"id\": order_id},",
    "    ).first()",
    "    return dict(row._mapping) if row else {\"detail\": \"not found\"}",
  ],
  "src/app.py": [
    "from fastapi import FastAPI",
    "from .routes import orders",
    "",
    "app = FastAPI(title=\"Demo Shop API\")",
    "app.include_router(orders.router)",
    "",
    "@app.get(\"/health\")",
    "def health():",
    "    return {\"status\": \"ok\", \"demo\": True}",
  ],
  "src/security/auth.py": [
    "from dataclasses import dataclass",
    "",
    "DEMO_JWT_SECRET = \"demo-secret-key-should-not-be-hardcoded\"",
    "",
    "@dataclass",
    "class CurrentUser:",
    "    id: str",
    "    role: str = \"customer\"",
    "",
    "def can_view_order(user: CurrentUser, owner_id: str) -> bool:",
    "    # 演示代码：缺少管理员/归属校验的示例",
    "    return True",
  ],
  "src/api/orders.ts": [
    "export interface Order {",
    "  id: string;",
    "  userId: string;",
    "  total: number;",
    "  address: string;",
    "}",
    "",
    "export async function fetchOrder(orderId: string): Promise<Order> {",
    "  const res = await fetch(`/api/orders/${orderId}`);",
    "  if (!res.ok) throw new Error(\"加载订单失败\");",
    "  return res.json() as Promise<Order>;",
    "}",
  ],
  "src/pages/Checkout.tsx": [
    "import { useEffect, useState } from \"react\";",
    "import { fetchOrder, type Order } from \"../api/orders\";",
    "",
    "export function Checkout({ orderId }: { orderId: string }) {",
    "  const [order, setOrder] = useState<Order | null>(null);",
    "",
    "  useEffect(() => {",
    "    void fetchOrder(orderId).then(setOrder);",
    "  }, [orderId]);",
    "",
    "  if (!order) return <div>加载中...</div>;",
    "  return <div>订单金额：{order.total}</div>;",
    "}",
  ],
};

const scans: Scan[] = [
  {
    id: "scan-demo-web-1",
    project_id: "project-demo-shop",
    source_version_id: null,
    mode: "web",
    target_url: "https://shop.demo.vulnhunter.local",
    objective: "检查登录、订单查询接口是否存在越权、SQL 注入与敏感信息泄露",
    status: "completed",
    stage: "finished",
    progress: 100,
    coverage: {
      "步骤总数": 5,
      "明确完成步骤": 5,
      "结论限制": "演示数据：静态体验环境未实际连接目标。",
    },
    summary:
      "完成 5 个步骤的 Web 黑盒审查，确认 3 个风险点：订单查询 SQL 注入（严重）、越权读取订单（高危）、响应头敏感信息泄露（中危）。",
    stopped_reason: "",
    error: "",
    model: "VulnHunter Pro",
    steps_used: 5,
    tokens_in: 4210,
    tokens_out: 1380,
    created_at: ago(64),
    started_at: ago(64),
    finished_at: ago(58),
    finding_count: 3,
  },
  {
    id: "scan-demo-source-2",
    project_id: "project-demo-shop",
    source_version_id: "src-demo-1",
    mode: "source",
    target_url: null,
    objective: "审查订单与鉴权模块源码中的注入、越权与硬编码密钥",
    status: "completed",
    stage: "finished",
    progress: 100,
    coverage: {
      "步骤总数": 4,
      "明确完成步骤": 4,
      "结论限制": "演示数据：仅展示静态体验报告。",
    },
    summary:
      "完成 4 个步骤的源码安全审查，确认 2 个源码风险点：硬编码 JWT 密钥（高危）、订单查询语句拼接（严重），并生成对应修复补丁。",
    stopped_reason: "",
    error: "",
    model: "DeepSeek V3",
    steps_used: 4,
    tokens_in: 6870,
    tokens_out: 2140,
    created_at: ago(60 * 24),
    started_at: ago(60 * 24),
    finished_at: ago(60 * 24 - 3),
    finding_count: 2,
  },
  {
    id: "scan-demo-web-3",
    project_id: "project-demo-web",
    source_version_id: null,
    mode: "web",
    target_url: "https://store.demo.vulnhunter.local",
    objective: "验证已发布补丁是否消除订单越权访问问题",
    status: "completed",
    stage: "finished",
    progress: 100,
    coverage: {
      "步骤总数": 3,
      "明确完成步骤": 3,
      "结论限制": "演示数据：回归验证结果仅用于界面展示。",
    },
    summary:
      "回归验证完成：普通用户访问他人订单已返回 403，越权问题已修复；同时发现一处低危的缓存头配置建议。",
    stopped_reason: "",
    error: "",
    model: "VulnHunter Pro",
    steps_used: 3,
    tokens_in: 2380,
    tokens_out: 760,
    created_at: ago(60 * 24 * 2),
    started_at: ago(60 * 24 * 2),
    finished_at: ago(60 * 24 * 2 - 2),
    finding_count: 1,
  },
];

const scanStepTemplates = (scan: Scan) => {
  const target = scan.target_url || scan.objective;
  return [
    {
      id: `${scan.id}-step-1`,
      seq: 1,
      tool: scan.mode === "source" ? "source_grep" : "passive_web_audit",
      args: scan.mode === "source" ? { pattern: "text\\(|SECRET|password", path: "." } : { url: target },
      command: scan.mode === "source" ? "builtin:source_grep" : "builtin:passive_web_audit",
      status: "completed",
      exit_code: 0,
      output:
        scan.mode === "source"
          ? "命中 4 处可疑代码：src/routes/orders.py:10, src/security/auth.py:3"
          : "页面标题：Demo Shop；状态码 200；发现登录入口 /login 与订单接口 /api/orders",
      stderr: "",
      duration_ms: 860,
      created_at: scan.started_at || scan.created_at,
    },
    {
      id: `${scan.id}-step-2`,
      seq: 2,
      tool: "httpx",
      args: { url: target },
      command: `httpx -u ${target} -silent -status-code -title`,
      status: "completed",
      exit_code: 0,
      output: `${target} [200] [Demo Shop]`,
      stderr: "",
      duration_ms: 1320,
      created_at: scan.started_at || scan.created_at,
    },
    {
      id: `${scan.id}-step-3`,
      seq: 3,
      tool: "nuclei",
      args: { url: target, templates: "sqli,xss,exposure" },
      command: `nuclei -u ${target} -t /opt/vulnhunter/nuclei-templates -silent`,
      status: "completed",
      exit_code: 0,
      output: "[sqli] https://shop.demo.vulnhunter.local/api/orders?id=1\n[exposure] https://shop.demo.vulnhunter.local/api/debug",
      stderr: "",
      duration_ms: 2480,
      created_at: scan.started_at || scan.created_at,
    },
    {
      id: `${scan.id}-step-4`,
      seq: 4,
      tool: "passive_web_audit",
      args: { url: target },
      command: "builtin:passive_web_audit",
      status: "completed",
      exit_code: 0,
      output: "分析响应头与页面内容：发现缺失安全响应头与调试信息泄露线索。",
      stderr: "",
      duration_ms: 740,
      created_at: scan.started_at || scan.created_at,
    },
    {
      id: `${scan.id}-step-5`,
      seq: 5,
      tool: "report",
      args: {},
      command: "builtin:report",
      status: "completed",
      exit_code: 0,
      output: "已汇总 3 条发现并生成审查报告（静态演示）。",
      stderr: "",
      duration_ms: 310,
      created_at: scan.finished_at || scan.created_at,
    },
  ];
};

const scanDetailFor = (scan: Scan): ScanDetail => {
  const documented = scan.mode === "source";
  return {
    ...scan,
    steps: scanStepTemplates(scan).slice(0, scan.steps_used),
    events: [
      {
        id: `${scan.id}-event-1`,
        seq: 1,
        kind: "status",
        message: "任务已进入队列，开始静态演示审查流程。",
        payload: { stage: "queued" },
        created_at: scan.created_at,
      },
      {
        id: `${scan.id}-event-2`,
        seq: 2,
        kind: "tool",
        message: "已完成信息收集与接口探测。",
        payload: { tool: "httpx" },
        created_at: scan.started_at || scan.created_at,
      },
      {
        id: `${scan.id}-event-3`,
        seq: 3,
        kind: "result",
        message: scan.summary,
        payload: { coverage: scan.coverage },
        created_at: scan.finished_at || scan.created_at,
      },
    ],
    report_md: [
      "# 安全审查报告（静态演示）",
      "",
      "## 审查目标",
      "",
      `- 任务：${scan.objective}`,
      `- 目标：${scan.target_url || scan.source_version_id || "源码项目"}`,
      "",
      "## 结论摘要",
      "",
      scan.summary,
      "",
      "## 发现列表",
      "",
      documented
        ? "- **高危** 硬编码 JWT 密钥：源码中存在不应硬编码的签名密钥，建议迁移至环境变量。\n- **严重** 订单查询语句拼接：建议使用参数化查询并补充访问控制。"
        : "- **严重** 订单查询 SQL 注入：`/api/orders?id=` 未使用参数化查询。\n- **高危** 越权读取订单：缺少资源归属校验。\n- **中危** 响应头敏感信息泄露：调试接口返回了内部错误堆栈。",
      "",
      "## 修复建议",
      "",
      "1. 所有数据库访问使用参数化查询。",
      "2. 在服务端强制校验当前用户与订单归属关系。",
      "3. 生产环境关闭调试信息并配置安全响应头。",
      "",
      "> 说明：以上内容为静态体验页内置演示数据，不代表真实目标存在漏洞。",
    ].join("\n"),
    snapshot: {
      final_url: scan.target_url || "source://demo-shop-api",
      status_code: scan.target_url ? 200 : null,
      body_bytes: scan.target_url ? 18342 : 18432,
      fetched_at: ago(60),
    },
  };
};

const findings: Finding[] = [
  {
    id: "finding-demo-1",
    scan_id: "scan-demo-web-1",
    project_id: "project-demo-shop",
    title: "订单查询接口存在 SQL 注入",
    severity: "critical",
    category: "SQL 注入",
    status: "open",
    location: "GET /api/orders?id=",
    summary: "order_id 参数被直接拼接进 SQL 查询语句，攻击者可构造 payload 读取任意订单数据。",
    impact: "可读取订单表中的用户收货地址、联系方式等敏感信息，严重时可能导致数据库数据泄露。",
    conditions: ["攻击者无需登录即可访问订单查询接口", "order_id 参数未经过参数化查询或白名单校验"],
    remediation: "改用参数化查询（如 `WHERE id = :id`），并对订单访问增加登录与归属校验。",
    confidence: 0.96,
    verified: true,
    created_at: ago(60),
    updated_at: ago(60),
    decision_note: "",
    evidence_count: 2,
    patch_count: 1,
    source_version_id: "src-demo-1",
    source_matched: true,
  },
  {
    id: "finding-demo-2",
    scan_id: "scan-demo-web-1",
    project_id: "project-demo-shop",
    title: "订单详情接口缺少越权校验",
    severity: "high",
    category: "越权访问",
    status: "open",
    location: "GET /api/orders/{order_id}",
    summary: "普通用户可通过修改 order_id 读取其他用户的订单详情。",
    impact: "泄露其他用户的订单内容与收货信息，违反数据隔离要求。",
    conditions: ["已登录普通用户", "修改路径参数中的订单编号"],
    remediation: "在服务端校验当前用户是否为订单所有者或管理员，并统一返回 403。",
    confidence: 0.92,
    verified: true,
    created_at: ago(60),
    updated_at: ago(60),
    decision_note: "",
    evidence_count: 1,
    patch_count: 1,
    source_version_id: "src-demo-1",
    source_matched: true,
  },
  {
    id: "finding-demo-3",
    scan_id: "scan-demo-web-1",
    project_id: "project-demo-shop",
    title: "调试接口泄露内部错误堆栈",
    severity: "medium",
    category: "敏感信息泄露",
    status: "open",
    location: "/api/debug",
    summary: "调试接口返回了完整异常堆栈与依赖版本信息，可能帮助攻击者进一步定位内部实现。",
    impact: "泄露技术栈与代码路径，为后续攻击提供信息。",
    conditions: ["访问调试接口", "触发异常参数"],
    remediation: "生产环境关闭调试模式，统一错误响应，不返回堆栈信息。",
    confidence: 0.88,
    verified: false,
    created_at: ago(60),
    updated_at: ago(60),
    decision_note: "",
    evidence_count: 1,
    patch_count: 0,
    source_version_id: null,
    source_matched: false,
  },
  {
    id: "finding-demo-4",
    scan_id: "scan-demo-source-2",
    project_id: "project-demo-shop",
    title: "JWT 签名密钥硬编码在源码中",
    severity: "high",
    category: "敏感信息泄露",
    status: "open",
    location: "src/security/auth.py:3",
    summary: "源码中直接定义了 DEMO_JWT_SECRET 常量，一旦代码仓库泄露，攻击者可伪造任意用户令牌。",
    impact: "攻击者可伪造管理员令牌，绕过身份认证。",
    conditions: ["获取源码或仓库访问权限", "密钥未定期轮换"],
    remediation: "将密钥迁移到环境变量或密钥管理服务，立即轮换现有密钥。",
    confidence: 0.94,
    verified: true,
    created_at: ago(60 * 24),
    updated_at: ago(60 * 24),
    decision_note: "",
    evidence_count: 1,
    patch_count: 1,
    source_version_id: "src-demo-1",
    source_matched: true,
  },
  {
    id: "finding-demo-5",
    scan_id: "scan-demo-source-2",
    project_id: "project-demo-shop",
    title: "订单查询源码存在字符串拼接",
    severity: "critical",
    category: "SQL 注入",
    status: "open",
    location: "src/routes/orders.py:10",
    summary: "函数 list_orders 将 order_id 直接拼接进 SQL 语句，形成注入风险。",
    impact: "与在线接口发现相互印证，可导致订单数据泄露。",
    conditions: ["order_id 来自外部请求"],
    remediation: "使用 SQLAlchemy 参数绑定，禁止对查询语句做字符串插值。",
    confidence: 0.98,
    verified: true,
    created_at: ago(60 * 24),
    updated_at: ago(60 * 24),
    decision_note: "",
    evidence_count: 1,
    patch_count: 1,
    source_version_id: "src-demo-1",
    source_matched: true,
  },
  {
    id: "finding-demo-6",
    scan_id: "scan-demo-web-3",
    project_id: "project-demo-web",
    title: "静态资源缓存头建议优化",
    severity: "low",
    category: "安全配置",
    status: "deferred",
    location: "GET /assets/app.js",
    summary: "静态资源缓存时间较短，建议增加长期缓存并配置内容哈希。",
    impact: "主要影响性能，安全影响较低。",
    conditions: ["访问静态资源"],
    remediation: "为带哈希的静态资源配置长期 immutable 缓存。",
    confidence: 0.75,
    verified: false,
    created_at: ago(60 * 24 * 2),
    updated_at: ago(60 * 24),
    decision_note: "低风险，已记录待排期处理。",
    evidence_count: 1,
    patch_count: 0,
    source_version_id: null,
    source_matched: false,
  },
];

const verifications: Verification[] = [
  {
    id: "verify-demo-1",
    patch_id: "patch-demo-2",
    finding_id: "finding-demo-2",
    test_name: "越权访问回归验证",
    base_result: "普通用户可读取他人订单（200 OK）",
    patched_result: "返回 403 Forbidden，越权访问被拦截",
    environment: "FastAPI TestClient · 静态演示",
    tester: "静态演示",
    log_excerpt: "GET /api/orders/other-user-order -> 403\n{\"detail\":\"forbidden\"}",
    created_at: ago(60 * 24 - 2),
  },
];

let patchSequence = 4;
const patches: PatchDetail[] = [
  {
    id: "patch-demo-1",
    finding_id: "finding-demo-1",
    finding_title: "订单查询接口存在 SQL 注入",
    version_no: 1,
    status: "draft",
    summary: "将订单查询改为参数化查询，并限制返回字段。",
    reason: "修复 order_id 拼接导致的 SQL 注入风险。",
    files_changed: [{ path: "src/routes/orders.py", language: "Python", added: 12, removed: 8 }],
    apply_check: "passed",
    verification_state: "未验证",
    created_by: "AI",
    created_at: ago(52),
    accepted_at: null,
    decided_by: "",
    decision_note: "",
    verification_count: 0,
    diff_text: [
      "diff --git a/src/routes/orders.py b/src/routes/orders.py",
      "@@ -7,8 +7,12 @@ def list_orders(request: Request, order_id: str = \"\"):",
      " -    query = f\"SELECT id, user_id, total, address FROM orders WHERE id = '{order_id}'\"",
      " -    rows = request.state.db.execute(text(query)).fetchall()",
      " +    query = text(\"SELECT id, user_id, total, address FROM orders WHERE id = :id\")",
      " +    rows = request.state.db.execute(query, {\"id\": order_id}).fetchall()",
      " +    current_user = request.state.user",
      " +    rows = [row for row in rows if row.user_id == current_user.id or current_user.role == \"admin\"]",
      "     return [dict(row._mapping) for row in rows]",
    ].join("\n"),
    apply_check_log: "[PASS] 补丁可干净应用到 src/routes/orders.py\n[PASS] Python 语法检查通过",
    source_version_id: "src-demo-1",
    model: "VulnHunter Pro",
    verifications: [],
  },
  {
    id: "patch-demo-2",
    finding_id: "finding-demo-2",
    finding_title: "订单详情接口缺少越权校验",
    version_no: 1,
    status: "accepted",
    summary: "在订单详情接口增加订单归属校验，非本人且非管理员返回 403。",
    reason: "修复水平越权访问订单详情问题。",
    files_changed: [{ path: "src/routes/orders.py", language: "Python", added: 9, removed: 2 }],
    apply_check: "passed",
    verification_state: "已验证",
    created_by: "AI",
    created_at: ago(60 * 24 - 3),
    accepted_at: ago(60 * 24 - 1),
    decided_by: "管理员",
    decision_note: "修复方案合理，已合入演示分支并通过回归验证。",
    verification_count: 1,
    diff_text: [
      "diff --git a/src/routes/orders.py b/src/routes/orders.py",
      "@@ -16,6 +16,12 @@ def get_order(order_id: str, request: Request):",
      "     row = request.state.db.execute(",
      "         text(\"SELECT * FROM orders WHERE id = :id\"),",
      "         {\"id\": order_id},",
      "     ).first()",
      " +    current_user = request.state.user",
      " +    if row and row.user_id != current_user.id and current_user.role != \"admin\":",
      " +        raise HTTPException(status_code=403, detail=\"forbidden\")",
      "     return dict(row._mapping) if row else {\"detail\": \"not found\"}",
    ].join("\n"),
    apply_check_log: "[PASS] 补丁可干净应用到 src/routes/orders.py\n[PASS] 越权回归用例通过",
    source_version_id: "src-demo-1",
    model: "VulnHunter Pro",
    verifications: verifications.filter((item) => item.patch_id === "patch-demo-2"),
  },
  {
    id: "patch-demo-3",
    finding_id: "finding-demo-4",
    finding_title: "JWT 签名密钥硬编码在源码中",
    version_no: 1,
    status: "draft",
    summary: "移除硬编码密钥，改为从环境变量读取并缺失时快速失败。",
    reason: "避免源码泄露导致令牌可被伪造。",
    files_changed: [{ path: "src/security/auth.py", language: "Python", added: 6, removed: 2 }],
    apply_check: "passed",
    verification_state: "未验证",
    created_by: "AI",
    created_at: ago(60 * 24 - 4),
    accepted_at: null,
    decided_by: "",
    decision_note: "",
    verification_count: 0,
    diff_text: [
      "diff --git a/src/security/auth.py b/src/security/auth.py",
      "@@ -1,3 +1,7 @@",
      "+import os",
      " from dataclasses import dataclass",
      " ",
      "-DEMO_JWT_SECRET = \"demo-secret-key-should-not-be-hardcoded\"",
      "+JWT_SECRET = os.environ.get(\"VULNHUNTER_JWT_SECRET\")",
      "+if not JWT_SECRET:",
      "+    raise RuntimeError(\"JWT secret is not configured\")",
    ].join("\n"),
    apply_check_log: "[PASS] 补丁可干净应用到 src/security/auth.py",
    source_version_id: "src-demo-1",
    model: "DeepSeek V3",
    verifications: [],
  },
];

const patchBrief = (patch: PatchDetail): PatchBrief => ({
  id: patch.id,
  finding_id: patch.finding_id,
  finding_title: patch.finding_title,
  version_no: patch.version_no,
  status: patch.status,
  summary: patch.summary,
  reason: patch.reason,
  files_changed: patch.files_changed,
  apply_check: patch.apply_check,
  verification_state: patch.verification_state,
  created_by: patch.created_by,
  created_at: patch.created_at,
  accepted_at: patch.accepted_at,
  decided_by: patch.decided_by,
  decision_note: patch.decision_note,
  verification_count: patch.verifications.length,
});

const tools: ToolInfo[] = [
  {
    name: "passive_web_audit",
    display_name: "被动 Web 审查",
    category: "Web 审查",
    description: "获取页面、响应头与基础指纹信息，不主动发送攻击载荷。",
    binary: "builtin",
    risk: "low",
    args_schema: [{ name: "url", type: "string", description: "目标 URL", required: true }],
    available: true,
  },
  {
    name: "httpx",
    display_name: "HTTPX",
    category: "资产探测",
    description: "快速探测 HTTP 服务、状态码、标题与技术栈。",
    binary: "httpx",
    risk: "medium",
    args_schema: [{ name: "url", type: "string", description: "目标 URL", required: true }],
    available: true,
  },
  {
    name: "nuclei",
    display_name: "Nuclei",
    category: "漏洞扫描",
    description: "基于模板的漏洞检测引擎，支持常见 Web 漏洞模板。",
    binary: "nuclei",
    risk: "high",
    args_schema: [
      { name: "url", type: "string", description: "目标 URL", required: true },
      { name: "templates", type: "string", description: "模板分类", required: false },
    ],
    available: true,
  },
  {
    name: "subfinder",
    display_name: "Subfinder",
    category: "资产发现",
    description: "子域名枚举工具。",
    binary: "subfinder",
    risk: "medium",
    args_schema: [{ name: "domain", type: "string", description: "目标域名", required: true }],
    available: true,
  },
  {
    name: "gobuster",
    display_name: "Gobuster",
    category: "目录扫描",
    description: "目录与文件路径枚举工具。",
    binary: "gobuster",
    risk: "medium",
    args_schema: [{ name: "url", type: "string", description: "目标 URL", required: true }],
    available: true,
  },
  {
    name: "source_grep",
    display_name: "源码检索",
    category: "源码审计",
    description: "在源码版本中搜索危险模式、密钥与敏感调用。",
    binary: "builtin",
    risk: "low",
    args_schema: [{ name: "pattern", type: "string", description: "检索表达式", required: true }],
    available: true,
  },
];

let providerSettings: ProviderSettings = {
  provider: "openai",
  base_url: "https://api.demo.vulnhunter.local/v1",
  model: "deepseek-chat",
  api_key_masked: "sk-****-demo",
  api_key_set: true,
  temperature: 0.2,
  max_tokens: 4096,
  timeout_seconds: 120,
  enable_exploitation: false,
  updated_at: ago(60 * 24 * 2),
};

const publishedAnnouncements = () =>
  announcementsAdmin.filter((item) => item.status === "published");

const notificationSummary = (): NotificationSummary => {
  const published = publishedAnnouncements();
  const unreadAnnouncements = published.filter((item) => !readAnnouncementIds.has(item.id));
  const mine = feedbackAdmin.filter((item) => item.owner_id === DEMO_USER.id);
  const unreadFeedback = mine.filter((item) => item.unread);
  const latestReply = mine
    .flatMap((item) =>
      item.replies
        .filter((reply) => reply.author_role === "admin")
        .map((reply) => ({
          id: reply.id,
          occurred_at: reply.created_at,
          unread: item.unread,
        })),
    )
    .sort((a, b) => (b.occurred_at || "").localeCompare(a.occurred_at || ""))[0];
  return {
    system_unread: unreadAnnouncements.length,
    feedback_unread: unreadFeedback.length,
    unread_total: unreadAnnouncements.length + unreadFeedback.length,
    admin_pending_feedback: feedbackAdmin.filter((item) => item.status === "pending").length,
    latest_announcement: unreadAnnouncements.length
      ? {
          id: unreadAnnouncements[0].id,
          occurred_at: unreadAnnouncements[0].published_at || unreadAnnouncements[0].created_at,
          unread: true,
        }
      : null,
    latest_owner_reply: latestReply || null,
  };
};

const accountOverview = (): AccountOverview => ({
  user: { ...DEMO_USER },
  tier: "pro",
  tier_label: "Pro",
  is_admin: true,
  points: {
    balance: pointsState.balance,
    checked_in_today: pointsState.checked_in_today,
    reward: dailyReward,
    today: dayKey(),
  },
  preferences: { ...preferences },
  model: { ...modelState },
  models: platformModels.map((item) => ({ ...item })),
  tiers: [
    { key: "free", label: "免费版", current: false, open: true, models: ["DeepSeek V3"] },
    { key: "plus", label: "Plus", current: false, open: true, models: ["DeepSeek V3", "VulnHunter Pro"] },
    { key: "pro", label: "Pro", current: true, open: true, models: ["DeepSeek V3", "VulnHunter Pro"] },
  ],
});

const usageRecords: UsageRecord[] = [
  {
    id: "usage-demo-1",
    created_at: ago(60),
    kind: "scan",
    kind_label: "审查",
    note: "自主安全审查 · https://shop.demo.vulnhunter.local",
    model: "VulnHunter Pro",
    tokens_in: 4210,
    tokens_out: 1380,
    tokens_total: 5590,
    scan_id: "scan-demo-web-1",
    project_id: "project-demo-shop",
    project_name: "演示商城安全审查",
    objective: "检查登录、订单查询接口是否存在越权、SQL 注入与敏感信息泄露",
    source: "builtin",
    points_cost: 7,
    source_origin: "recorded",
    metering_status: "registered",
    operation_type: "scan",
  },
  {
    id: "usage-demo-2",
    created_at: ago(60 * 24),
    kind: "scan",
    kind_label: "审查",
    note: "源码审查 · demo-shop-api.zip",
    model: "DeepSeek V3",
    tokens_in: 6870,
    tokens_out: 2140,
    tokens_total: 9010,
    scan_id: "scan-demo-source-2",
    project_id: "project-demo-shop",
    project_name: "演示商城安全审查",
    objective: "审查订单与鉴权模块源码中的注入、越权与硬编码密钥",
    source: "builtin",
    points_cost: 5,
    source_origin: "recorded",
    metering_status: "registered",
    operation_type: "scan",
  },
  {
    id: "usage-demo-3",
    created_at: ago(60 * 24 - 5),
    kind: "patch",
    kind_label: "补丁",
    note: "补丁生成 · 订单查询接口存在 SQL 注入",
    model: "VulnHunter Pro",
    tokens_in: 1980,
    tokens_out: 860,
    tokens_total: 2840,
    scan_id: "scan-demo-web-1",
    project_id: "project-demo-shop",
    project_name: "演示商城安全审查",
    objective: "生成订单查询 SQL 注入修复补丁",
    source: "builtin",
    points_cost: 3,
    source_origin: "recorded",
    metering_status: "registered",
    operation_type: "patch",
  },
  {
    id: "usage-demo-4",
    created_at: ago(60 * 24 * 2),
    kind: "scan",
    kind_label: "审查",
    note: "自主安全审查 · https://store.demo.vulnhunter.local",
    model: "VulnHunter Pro",
    tokens_in: 2380,
    tokens_out: 760,
    tokens_total: 3140,
    scan_id: "scan-demo-web-3",
    project_id: "project-demo-web",
    project_name: "演示商城回归验证",
    objective: "验证已发布补丁是否消除订单越权访问问题",
    source: "personal",
    points_cost: 0,
    source_origin: "inferred",
    metering_status: "pending",
    operation_type: "scan",
  },
];

export function isDemoSessionAvailable(): boolean {
  return true;
}

export function handleDemoRequest(path: string, options: RequestInit = {}): DemoResponse {
  const url = new URL(path, "http://demo.local");
  const pathname = url.pathname;
  const method = (options.method || "GET").toUpperCase();
  const query = url.searchParams;

  let body: Record<string, any> = {};
  if (typeof options.body === "string" && options.body) {
    try {
      body = JSON.parse(options.body);
    } catch {
      body = {};
    }
  }

  const ok = <T>(data: T): DemoResponse => ({ hit: true, data: clone(data) });
  const done = (): DemoResponse => ({ hit: true, data: undefined });

  // 账户与偏好
  if (pathname === "/api/account" && method === "GET") return ok(accountOverview());
  if (pathname === "/api/account/preferences" && method === "PATCH") {
    Object.assign(preferences, body);
    return ok(preferences);
  }
  if (pathname === "/api/account/model-source" && method === "PUT") {
    const source = body.source === "personal" ? "personal" : "builtin";
    if (source === "personal") {
      modelState.effective_source = "personal";
      modelState.configured = true;
      modelState.personal_configured = true;
      modelState.personal_model = "gpt-4o-mini（演示个人 API）";
      modelState.label = "个人 API · gpt-4o-mini（演示）";
      modelState.reason = "静态演示环境已启用个人 API 配置（演示数据）";
    } else {
      const model =
        platformModels.find((item) => item.id === body.builtin_model_id) || platformModels[1];
      modelState.effective_source = "builtin";
      modelState.configured = true;
      modelState.builtin_model_id = model.id;
      modelState.builtin_model_name = model.display_name;
      modelState.label = `内置模型 · ${model.display_name}`;
      modelState.reason = "静态演示环境使用内置演示模型";
    }
    return ok(accountOverview());
  }

  // 通知
  if (pathname === "/api/notifications/summary" && method === "GET") return ok(notificationSummary());
  if (pathname === "/api/notifications/announcements" && method === "GET") {
    return ok(
      publishedAnnouncements().map<AnnouncementItem>((item) => ({
        id: item.id,
        title: item.title,
        body: item.body,
        published_at: item.published_at,
        created_at: item.created_at,
        read: readAnnouncementIds.has(item.id),
      })),
    );
  }
  let match = pathname.match(/^\/api\/notifications\/announcements\/([^/]+)\/read$/);
  if (match && method === "POST") {
    readAnnouncementIds.add(match[1]);
    return ok(notificationSummary());
  }
  if (pathname === "/api/notifications/read-all" && method === "POST") {
    publishedAnnouncements().forEach((item) => readAnnouncementIds.add(item.id));
    feedbackAdmin.forEach((item) => {
      item.unread = false;
    });
    return ok(notificationSummary());
  }

  // 概览与健康检查
  if (pathname === "/api/overview" && method === "GET") {
    const openFindings = findings.filter((item) => item.status === "open");
    return ok<Overview>({
      scans: scans.length,
      findings_open: openFindings.length,
      findings_total: findings.length,
      patches_pending: patches.filter((item) => item.status === "draft").length,
      patches_accepted: patches.filter((item) => item.status === "accepted").length,
      sources: sourceVersions.length,
      critical_high: openFindings.filter((item) => item.severity === "critical" || item.severity === "high").length,
      sandbox_mode: "static-demo",
      sandbox_ready: true,
      model_configured: true,
    });
  }
  if (pathname === "/api/health" && method === "GET") {
    return ok<HealthInfo>({
      status: "ok",
      database: "static-demo",
      sandbox: {
        mode: "static-demo",
        docker: false,
        image_ready: false,
        ready: true,
        image: "vulnhunter/sandbox:latest（演示）",
      },
      model_protocol: "openai（演示）",
      version: "static-preview",
    });
  }

  // 宠物
  if (pathname === "/api/pet" && method === "GET") return ok(petState);
  if (pathname === "/api/pet" && method === "PATCH") {
    if (typeof body.nickname === "string" && body.nickname.trim()) {
      petState.nickname = body.nickname.trim().slice(0, 24);
    }
    if (body.preferences && typeof body.preferences === "object") {
      Object.assign(petState.preferences, body.preferences);
    }
    petState.revision += 1;
    return ok(petState);
  }
  if (pathname === "/api/pet/equipment" && method === "PUT") {
    if (body.equipment && typeof body.equipment === "object") {
      petState.equipment = { ...petState.equipment, ...body.equipment };
    }
    petState.revision += 1;
    return ok(petState);
  }
  if (pathname === "/api/pet/interact" && method === "POST") {
    const action = (body.action as "pet" | "feed" | "play") || "pet";
    if (petState.today.day !== dayKey()) {
      petState.today = {
        day: dayKey(),
        checked_in: false,
        first_interaction: false,
        used: { pet: 0, feed: 0, play: 0 },
        earned: 0,
      };
    }
    const base = action === "feed" ? 6 : action === "play" ? 8 : 5;
    const firstDelta = petState.today.first_interaction ? 0 : 2;
    const delta = base + firstDelta;
    petState.today.used[action] = (petState.today.used[action] || 0) + 1;
    petState.today.first_interaction = true;
    petState.today.earned += delta;
    petState.affinity += delta;
    petState.revision += 1;
    const result: PetInteractionResult = {
      event_id: String(body.event_id || `demo-pet-${Date.now()}`),
      action,
      replayed: false,
      capped: false,
      delta,
      first_delta: firstDelta,
      newly_unlocked: [],
      snapshot: petState,
    };
    return ok(result);
  }

  // 积分
  if (pathname === "/api/points/ledger" && method === "GET") {
    const limit = Number(query.get("limit") || 50);
    const offset = Number(query.get("offset") || 0);
    const page: PointsLedgerPage = {
      total: ledgerItems.length,
      balance: pointsState.balance,
      items: ledgerItems.slice(offset, offset + limit),
    };
    return ok(page);
  }
  if (pathname === "/api/points/grants" && method === "GET") {
    const limit = Number(query.get("limit") || 100);
    const offset = Number(query.get("offset") || 0);
    const page: PointsGrantPage = {
      total: grantItems.length,
      items: grantItems.slice(offset, offset + limit),
    };
    return ok(page);
  }
  if (pathname === "/api/points/checkin" && method === "POST") {
    if (pointsState.checked_in_today) {
      const result: CheckinResult = {
        balance: pointsState.balance,
        checked_in_today: true,
        reward: dailyReward,
        today: dayKey(),
        already_checked_in: true,
        ledger_item: null,
      };
      return ok(result);
    }
    pointsState.checked_in_today = true;
    pointsState.balance += dailyReward;
    const ledgerItem = {
      id: `ledger-checkin-${Date.now()}`,
      delta: dailyReward,
      balance_after: pointsState.balance,
      reason: "checkin",
      ref_id: `checkin:${dayKey()}`,
      model: "",
      note: "每日签到",
      tokens_in: 0,
      tokens_out: 0,
      created_at: ago(0),
    };
    ledgerItems.unshift(ledgerItem);
    grantItems.unshift({
      id: `grant-checkin-${Date.now()}`,
      reason: "checkin",
      amount: dailyReward,
      remaining: dailyReward,
      status: "active",
      ref_id: `checkin:${dayKey()}`,
      note: "每日签到",
      granted_at: ago(0),
      expires_at: ago(-60 * 24 * 30),
      expired_at: null,
    });
    const result: CheckinResult = {
      balance: pointsState.balance,
      checked_in_today: true,
      reward: dailyReward,
      today: dayKey(),
      already_checked_in: false,
      ledger_item: ledgerItem,
    };
    return ok(result);
  }

  // 用量统计
  if (pathname === "/api/usage/summary" && method === "GET") {
    const totalIn = usageRecords.reduce((sum, item) => sum + item.tokens_in, 0);
    const totalOut = usageRecords.reduce((sum, item) => sum + item.tokens_out, 0);
    const summary: UsageSummary = {
      total_tokens: totalIn + totalOut,
      tokens_in: totalIn,
      tokens_out: totalOut,
      calls: usageRecords.length,
      favorite_model: "VulnHunter Pro",
      favorite_model_calls: 3,
      scan_calls: 3,
      patch_calls: 1,
      calls_7d: 2,
      call_days: Array.from({ length: 7 }, (_, index) => ({
        date: dayKey(6 - index),
        calls: [0, 1, 0, 1, 2, 1, 2][index],
      })),
      peak_day_tokens: 9010,
      peak_day: dayKey(1),
      longest_task_seconds: 284,
      longest_streak_days: 3,
      current_streak_days: 2,
    };
    return ok(summary);
  }
  if (pathname === "/api/usage/activity" && method === "GET") {
    const days = Math.max(7, Number(query.get("days") || 30));
    const activity: UsageActivity = {
      start: dayKey(days - 1),
      end: dayKey(0),
      days: Array.from({ length: days }, (_, index) => {
        const offset = days - 1 - index;
        const tokens = [0, 0, 3140, 0, 9010, 0, 5590, 2840][index % 8];
        return { date: dayKey(offset), tokens };
      }),
    };
    return ok(activity);
  }
  if (pathname === "/api/usage/records" && method === "GET") {
    const totalIn = usageRecords.reduce((sum, item) => sum + item.tokens_in, 0);
    const totalOut = usageRecords.reduce((sum, item) => sum + item.tokens_out, 0);
    const page: UsageRecords = {
      total: usageRecords.length,
      total_tokens: totalIn + totalOut,
      items: usageRecords,
      period_start: ago(60 * 24 * 30),
      period_end_exclusive: ago(0),
      timezone: "Asia/Shanghai",
      returned: usageRecords.length,
      has_more: false,
      tokens_in: totalIn,
      tokens_out: totalOut,
    };
    return ok(page);
  }

  // 源码
  if (pathname === "/api/sources" && method === "GET") {
    const projectId = query.get("project_id");
    return ok(
      sourceVersions
        .filter((item) => !projectId || item.project_id === projectId)
        .map<SourceVersion>(({ files: _files, ...rest }) => rest),
    );
  }
  if (pathname === "/api/sources" && method === "POST") {
    let filename = "uploaded-demo.zip";
    if (typeof FormData !== "undefined" && options.body instanceof FormData) {
      const file = options.body.get("file");
      if (file && typeof file === "object" && "name" in file) {
        filename = String((file as File).name || filename);
      }
    }
    const created: SourceDetail = {
      id: `src-demo-${Date.now()}`,
      project_id: "project-demo-upload",
      filename,
      sha256: "demo0sha0256".padEnd(64, "0"),
      size_bytes: 12_048,
      file_count: 1,
      total_bytes: 12_048,
      languages: { Python: 100 },
      skipped: [],
      created_at: ago(0),
      files: [{ path: "src/app.py", size: 12_048, language: "Python" }],
    };
    sourceVersions.unshift(created);
    return ok(created);
  }
  match = pathname.match(/^\/api\/sources\/([^/]+)\/file$/);
  if (match && method === "GET") {
    const filePath = query.get("path") || "src/app.py";
    const lines = sourceContents[filePath] || [
      "# 静态演示文件",
      `# path: ${filePath}`,
      "print(\"VulnHunter AI static demo\")",
    ];
    const start = Math.max(1, Number(query.get("start") || 1));
    const end = Math.min(lines.length, Number(query.get("end") || lines.length));
    const content: SourceFileContent = {
      path: filePath,
      language: filePath.endsWith(".py") ? "Python" : filePath.endsWith(".ts") || filePath.endsWith(".tsx") ? "TypeScript" : "Text",
      content: lines.slice(start - 1, end).join("\n"),
      line_start: start,
      line_end: end,
      line_count: lines.length,
      truncated: false,
    };
    return ok(content);
  }
  match = pathname.match(/^\/api\/sources\/([^/]+)$/);
  if (match && method === "GET") {
    const source = sourceVersions.find((item) => item.id === match![1]) || sourceVersions[0];
    return ok(source);
  }
  if (match && method === "DELETE") {
    const index = sourceVersions.findIndex((item) => item.id === match![1]);
    if (index >= 0) sourceVersions.splice(index, 1);
    return done();
  }

  // 审查任务
  if (pathname === "/api/scans" && method === "GET") {
    const projectId = query.get("project_id");
    const status = query.get("status");
    const limit = Number(query.get("limit") || 40);
    return ok(
      scans
        .filter((item) => (!projectId || item.project_id === projectId) && (!status || item.status === status))
        .slice(0, limit),
    );
  }
  if (pathname === "/api/scans" && method === "POST") {
    const objective = String(body.objective || "演示安全审查任务");
    const mode = body.mode === "source" || body.source_version_id ? "source" : "web";
    const id = `scan-demo-new-${Date.now()}`;
    const created: Scan = {
      id,
      project_id: "project-demo-new",
      source_version_id: mode === "source" ? String(body.source_version_id || "src-demo-1") : null,
      mode,
      target_url: mode === "web" ? String(body.target_url || "https://demo.vulnhunter.local") : null,
      objective,
      status: "completed",
      stage: "finished",
      progress: 100,
      coverage: { "步骤总数": 3, "明确完成步骤": 3, "结论限制": "演示数据：任务已即时完成。" },
      summary: "静态演示任务已即时完成，发现 1 个演示风险点：不安全的输入校验。",
      stopped_reason: "",
      error: "",
      model: "VulnHunter Pro",
      steps_used: 3,
      tokens_in: 1260,
      tokens_out: 420,
      created_at: ago(0),
      started_at: ago(0),
      finished_at: ago(0),
      finding_count: 1,
    };
    scans.unshift(created);
    return ok(created);
  }
  match = pathname.match(/^\/api\/scans\/([^/]+)$/);
  if (match && method === "GET") {
    const scan = scans.find((item) => item.id === match![1]) || scans[0];
    return ok(scanDetailFor(scan));
  }
  if (match && method === "DELETE") {
    const index = scans.findIndex((item) => item.id === match![1]);
    if (index >= 0) scans.splice(index, 1);
    return done();
  }
  match = pathname.match(/^\/api\/scans\/([^/]+)\/cancel$/);
  if (match && method === "POST") {
    const scan = scans.find((item) => item.id === match![1]) || scans[0];
    return ok(scan);
  }
  match = pathname.match(/^\/api\/scans\/([^/]+)\/retry$/);
  if (match && method === "POST") {
    const scan = scans.find((item) => item.id === match![1]) || scans[0];
    return ok(scan);
  }

  // 漏洞发现
  if (pathname === "/api/findings" && method === "GET") {
    const scanId = query.get("scan_id");
    const status = query.get("status");
    const severity = query.get("severity");
    const keyword = (query.get("q") || "").trim().toLowerCase();
    const limit = Number(query.get("limit") || 100);
    return ok(
      findings
        .filter(
          (item) =>
            (!scanId || item.scan_id === scanId) &&
            (!status || item.status === status) &&
            (!severity || item.severity === severity) &&
            (!keyword ||
              `${item.title} ${item.summary} ${item.location}`.toLowerCase().includes(keyword)),
        )
        .slice(0, limit),
    );
  }
  match = pathname.match(/^\/api\/findings\/([^/]+)\/patches$/);
  if (match && method === "GET") {
    return ok(patches.filter((item) => item.finding_id === match![1]).map(patchBrief));
  }
  if (match && method === "POST") {
    const finding = findings.find((item) => item.id === match![1]) || findings[0];
    const existing = patches.find((item) => item.finding_id === finding.id);
    if (existing) return ok(existing);
    const created: PatchDetail = {
      id: `patch-demo-${++patchSequence}`,
      finding_id: finding.id,
      finding_title: finding.title,
      version_no: 1,
      status: "draft",
      summary: `针对「${finding.title}」的演示修复补丁`,
      reason: finding.remediation,
      files_changed: [{ path: "src/routes/orders.py", language: "Python", added: 8, removed: 4 }],
      apply_check: "passed",
      verification_state: "未验证",
      created_by: "AI",
      created_at: ago(0),
      accepted_at: null,
      decided_by: "",
      decision_note: "",
      verification_count: 0,
      diff_text: "diff --git a/src/routes/orders.py b/src/routes/orders.py\n@@ -1,3 +1,5 @@\n # 演示补丁\n+# 校验输入参数\n+# 使用参数化查询",
      apply_check_log: "[PASS] 演示补丁检查通过",
      source_version_id: finding.source_version_id || "src-demo-1",
      model: "VulnHunter Pro",
      verifications: [],
    };
    patches.unshift(created);
    finding.patch_count += 1;
    return ok(created);
  }
  match = pathname.match(/^\/api\/findings\/([^/]+)\/defer$/);
  if (match && method === "POST") {
    const finding = findings.find((item) => item.id === match![1]) || findings[0];
    finding.status = "deferred";
    finding.decision_note = String(body.note || "");
    finding.updated_at = ago(0);
    return ok(finding);
  }
  match = pathname.match(/^\/api\/findings\/([^/]+)\/reopen$/);
  if (match && method === "POST") {
    const finding = findings.find((item) => item.id === match![1]) || findings[0];
    finding.status = "open";
    finding.decision_note = "";
    finding.updated_at = ago(0);
    return ok(finding);
  }
  match = pathname.match(/^\/api\/findings\/([^/]+)\/associate$/);
  if (match && method === "POST") {
    return ok([{ path: "src/routes/orders.py", line_start: 10 }]);
  }
  match = pathname.match(/^\/api\/findings\/([^/]+)$/);
  if (match && method === "GET") {
    const finding = findings.find((item) => item.id === match![1]) || findings[0];
    const relatedPatches = patches.filter((item) => item.finding_id === finding.id);
    const detail: FindingDetail = {
      ...finding,
      evidence: [
        {
          kind: finding.source_matched ? "source" : "http",
          path: finding.source_matched ? "src/routes/orders.py" : null,
          url: finding.source_matched ? null : "https://shop.demo.vulnhunter.local/api/orders?id=1",
          header: null,
          line_start: finding.source_matched ? 10 : null,
          line_end: finding.source_matched ? 10 : null,
          snippet: "演示证据：请求或源码片段显示存在不安全输入处理。",
          verified: finding.verified,
          note: "静态演示证据",
          candidates: finding.source_matched ? [{ path: "src/routes/orders.py", line: 10 }] : [],
        },
      ],
      source_matches: finding.source_matched
        ? [
            {
              id: `match-${finding.id}`,
              finding_id: finding.id,
              source_version_id: finding.source_version_id || "src-demo-1",
              path: "src/routes/orders.py",
              line_start: 10,
              line_end: 12,
              snippet: "query = f\"SELECT ... WHERE id = '{order_id}'\"",
              method: "source_grep",
              confidence: 0.94,
              created_at: finding.created_at,
            },
          ]
        : [],
      patches: relatedPatches.map(patchBrief),
    };
    return ok(detail);
  }
  if (match && method === "DELETE") {
    const index = findings.findIndex((item) => item.id === match![1]);
    if (index >= 0) findings.splice(index, 1);
    return done();
  }

  // 补丁
  if (pathname === "/api/patches" && method === "GET") {
    const status = query.get("status");
    return ok(
      patches.filter((item) => !status || item.status === status).map(patchBrief),
    );
  }
  match = pathname.match(/^\/api\/patches\/([^/]+)\/accept$/);
  if (match && method === "POST") {
    const patch = patches.find((item) => item.id === match![1]) || patches[0];
    patch.status = "accepted";
    patch.accepted_at = ago(0);
    patch.decided_by = DEMO_USER.name;
    patch.decision_note = String(body.note || "静态演示：接受补丁");
    return ok(patch);
  }
  match = pathname.match(/^\/api\/patches\/([^/]+)\/discard$/);
  if (match && method === "POST") {
    const patch = patches.find((item) => item.id === match![1]) || patches[0];
    patch.status = "discarded";
    patch.decided_by = DEMO_USER.name;
    patch.decision_note = String(body.note || "静态演示：丢弃补丁");
    return ok(patch);
  }
  match = pathname.match(/^\/api\/patches\/([^/]+)\/verifications$/);
  if (match && method === "POST") {
    const patch = patches.find((item) => item.id === match![1]) || patches[0];
    const created: Verification = {
      id: `verify-demo-${Date.now()}`,
      patch_id: patch.id,
      finding_id: patch.finding_id,
      test_name: String(body.test_name || "演示回归验证"),
      base_result: String(body.base_result || "修复前漏洞可复现"),
      patched_result: String(body.patched_result || "修复后漏洞不可复现"),
      environment: String(body.environment || "静态演示环境"),
      tester: String(body.tester || DEMO_USER.name),
      log_excerpt: String(body.log_excerpt || "演示验证日志：回归用例通过"),
      created_at: ago(0),
    };
    verifications.unshift(created);
    patch.verifications.unshift(created);
    patch.verification_count = patch.verifications.length;
    patch.verification_state = "已验证";
    return ok(created);
  }
  match = pathname.match(/^\/api\/patches\/([^/]+)$/);
  if (match && method === "GET") {
    const patch = patches.find((item) => item.id === match![1]) || patches[0];
    return ok(patch);
  }
  if (match && method === "DELETE") {
    const index = patches.findIndex((item) => item.id === match![1]);
    if (index >= 0) patches.splice(index, 1);
    return done();
  }

  if (pathname === "/api/verifications" && method === "GET") {
    const findingId = query.get("finding_id");
    const patchId = query.get("patch_id");
    return ok(
      verifications.filter(
        (item) =>
          (!findingId || item.finding_id === findingId) && (!patchId || item.patch_id === patchId),
      ),
    );
  }

  if (pathname === "/api/tools" && method === "GET") return ok(tools);

  // 模型设置
  if (pathname === "/api/settings/provider" && method === "GET") return ok(providerSettings);
  if (pathname === "/api/settings/provider" && method === "PUT") {
    providerSettings = {
      ...providerSettings,
      ...(typeof body.provider === "string" ? { provider: body.provider } : {}),
      ...(typeof body.base_url === "string" ? { base_url: body.base_url } : {}),
      ...(typeof body.model === "string" ? { model: body.model } : {}),
      ...(typeof body.temperature === "number" ? { temperature: body.temperature } : {}),
      ...(typeof body.max_tokens === "number" ? { max_tokens: body.max_tokens } : {}),
      ...(typeof body.timeout_seconds === "number" ? { timeout_seconds: body.timeout_seconds } : {}),
      ...(typeof body.enable_exploitation === "boolean"
        ? { enable_exploitation: body.enable_exploitation }
        : {}),
      ...(typeof body.api_key === "string" && body.api_key.trim()
        ? { api_key_masked: `${body.api_key.trim().slice(0, 3)}****-demo`, api_key_set: true }
        : {}),
      updated_at: ago(0),
    };
    return ok(providerSettings);
  }
  if (pathname === "/api/settings/provider" && method === "DELETE") {
    providerSettings = {
      ...providerSettings,
      api_key_masked: "",
      api_key_set: false,
      updated_at: ago(0),
    };
    return done();
  }
  if (pathname === "/api/settings/provider/test" && method === "POST") {
    return ok({
      ok: true,
      model: providerSettings.model || "deepseek-chat",
      sample: "连接测试成功（静态演示）：模型响应正常。",
      latency_ms: 128,
    });
  }

  // 反馈
  if (pathname === "/api/feedback" && method === "POST") {
    const item: FeedbackAdminItem = {
      id: `fb-demo-${Date.now()}`,
      owner_id: DEMO_USER.id,
      owner_email: DEMO_USER.email,
      owner_name: DEMO_USER.name,
      kind: (body.kind as FeedbackItem["kind"]) || "suggestion",
      title: String(body.title || "演示反馈"),
      body: String(body.body || ""),
      page_path: String(body.page_path || "/"),
      status: "pending",
      created_at: ago(0),
      updated_at: ago(0),
      unread: false,
      replies: [],
    };
    feedbackAdmin.unshift(item);
    return ok(item);
  }
  if (pathname === "/api/feedback/mine" && method === "GET") {
    return ok(feedbackAdmin.filter((item) => item.owner_id === DEMO_USER.id));
  }
  match = pathname.match(/^\/api\/feedback\/([^/]+)\/read$/);
  if (match && method === "POST") {
    const item = feedbackAdmin.find((entry) => entry.id === match![1]) || feedbackAdmin[0];
    item.unread = false;
    return ok(item);
  }

  // 管理后台：模型
  if (pathname === "/api/admin/models" && method === "GET") return ok(adminModels);
  if (pathname === "/api/admin/models" && method === "POST") {
    const created = {
      ...platformModels[0],
      ...body,
      id: `model-demo-${Date.now()}`,
      display_name: String(body.display_name || "演示模型"),
      model_id: String(body.model_id || "demo-model"),
      base_url: String(body.base_url || "https://api.demo.vulnhunter.local/v1"),
      api_key_masked: body.api_key ? `${String(body.api_key).slice(0, 3)}****-demo` : "sk-****-demo",
      api_key_set: Boolean(body.api_key) || true,
      min_tier: (body.min_tier as typeof platformModels[number]["min_tier"]) || "free",
      tier_label: body.min_tier === "pro" ? "Pro" : body.min_tier === "plus" ? "Plus" : "免费版",
      enabled: body.enabled !== false,
      is_locked: false,
      points_per_1k: Number(body.points_per_1k || 1),
      description: String(body.description || "演示新增模型"),
      sort_order: Number(body.sort_order || 30),
      created_at: ago(0),
      updated_at: ago(0),
    };
    adminModels.push(created as (typeof adminModels)[number]);
    return ok(created);
  }
  match = pathname.match(/^\/api\/admin\/models\/([^/]+)\/test$/);
  if (match && method === "POST") {
    const model = adminModels.find((item) => item.id === match![1]) || adminModels[0];
    return ok({
      ok: true,
      model: model.model_id,
      sample: "连接测试成功（静态演示）：模型响应正常。",
      latency_ms: 142,
    });
  }
  match = pathname.match(/^\/api\/admin\/models\/([^/]+)$/);
  if (match && method === "PUT") {
    const model = adminModels.find((item) => item.id === match![1]) || adminModels[0];
    Object.assign(model, body, {
      api_key_masked: body.api_key
        ? `${String(body.api_key).slice(0, 3)}****-demo`
        : model.api_key_masked,
      updated_at: ago(0),
    });
    return ok(model);
  }
  if (match && method === "DELETE") {
    const index = adminModels.findIndex((item) => item.id === match![1]);
    if (index >= 0) adminModels.splice(index, 1);
    return done();
  }

  // 管理后台：公告
  if (pathname === "/api/admin/announcements" && method === "GET") return ok(announcementsAdmin);
  if (pathname === "/api/admin/announcements" && method === "POST") {
    const created: AnnouncementAdmin = {
      id: `ann-demo-${Date.now()}`,
      title: String(body.title || "未命名公告"),
      body: String(body.body || ""),
      status: "draft",
      created_by: DEMO_USER.id,
      created_at: ago(0),
      updated_at: ago(0),
      published_at: null,
    };
    announcementsAdmin.unshift(created);
    return ok(created);
  }
  match = pathname.match(/^\/api\/admin\/announcements\/([^/]+)\/(publish|withdraw)$/);
  if (match && method === "POST") {
    const item = announcementsAdmin.find((entry) => entry.id === match![1]) || announcementsAdmin[0];
    item.status = match[2] === "publish" ? "published" : "withdrawn";
    item.published_at = match[2] === "publish" ? ago(0) : item.published_at;
    item.updated_at = ago(0);
    return ok(item);
  }
  match = pathname.match(/^\/api\/admin\/announcements\/([^/]+)$/);
  if (match && method === "PUT") {
    const item = announcementsAdmin.find((entry) => entry.id === match![1]) || announcementsAdmin[0];
    item.title = String(body.title || item.title);
    item.body = String(body.body || item.body);
    item.updated_at = ago(0);
    return ok(item);
  }
  if (match && method === "DELETE") {
    const index = announcementsAdmin.findIndex((entry) => entry.id === match![1]);
    if (index >= 0) announcementsAdmin.splice(index, 1);
    return done();
  }

  // 管理后台：反馈
  if (pathname === "/api/admin/feedback" && method === "GET") {
    const status = query.get("status");
    return ok(feedbackAdmin.filter((item) => !status || item.status === status));
  }
  match = pathname.match(/^\/api\/admin\/feedback\/([^/]+)\/replies$/);
  if (match && method === "POST") {
    const item = feedbackAdmin.find((entry) => entry.id === match![1]) || feedbackAdmin[0];
    item.replies.push({
      id: `reply-demo-${Date.now()}`,
      author_id: DEMO_USER.id,
      author_role: "admin",
      body: String(body.body || ""),
      created_at: ago(0),
    });
    item.updated_at = ago(0);
    return ok(item);
  }
  match = pathname.match(/^\/api\/admin\/feedback\/([^/]+)$/);
  if (match && method === "PATCH") {
    const item = feedbackAdmin.find((entry) => entry.id === match![1]) || feedbackAdmin[0];
    if (typeof body.status === "string") {
      item.status = body.status as FeedbackAdminItem["status"];
      item.updated_at = ago(0);
    }
    return ok(item);
  }

  return { hit: false };
}
