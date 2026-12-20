# VulnHunter AI

面向开发团队与安全工程师的**自主安全审查工作台**。在对话式 Agent 中用自然语言描述目标，提交一个网址或一份源码 ZIP，Agent 会在隔离沙箱中调用专业工具完成检查，输出**带可核验证据**的问题清单；选中问题后可关联源码、生成可审阅的补丁版本，并登记本地回归测试结果。

平台同时提供账号中心、积分计费、内置模型与个人 API 双模型来源、消息与反馈、管理后台，以及像素宠物 Pip 等配套能力。

> 只允许对自己拥有授权的目标使用。未授权扫描可能违法。

---

## 1. 功能特性

### 1.1 对话式 AI 挖掘 Agent

- **一句话发起审查**：在 Agent 页面输入目标 URL 或上传源码 ZIP，用自然语言说明审查重点（例如「检查登录与上传接口是否存在注入和越权」）。
- **策略可配置**：支持选择本次任务可调用的工具范围、最大运行轮数等策略；历史对话保留在侧边栏「最近对话」，切换页面不丢失会话状态。
- **实时执行过程**：阶段进度、工具调用命令与输出、模型规划、问题记录以时间线形式实时展示；任务运行期间可主动终止，禁止重复提交。
- **访客可体验**：未登录也能浏览欢迎页与 Agent 界面，执行需要保存或消耗资源的操作时引导登录，登录后返回原页面。
- **结构化结果卡片**：审查完成后展示任务编号、关键指标、AI 总结与操作入口，可继续查看报告、问题清单或生成补丁。

### 1.2 网址与源码双模式审查

| 场景 | 操作 | 产出 |
| --- | --- | --- |
| 只有网址 | 提交 HTTP/HTTPS 页面并勾选授权 | 网页快照、响应头/Cookie/CSP/CORS/混合内容等确定性检查、Agent 追加的工具结论、执行时间线 |
| 只有源码 | 上传 ZIP 压缩包 | 文件索引、语言分布、覆盖率、静态分析问题，证据定位到真实文件与行号 |
| 网页问题需要修 | 选中问题后关联源码 | 自动匹配文件与行号；存在多个源码版本时可手动选择；匹配不到时标记为「未定位到源码」并支持手动指定 |
| 决定修复 | 生成候选补丁 | 模型给出最小改动，在独立副本上校验可应用，生成 `.patch`、完整修复包与差异记录 |
| 决定暂缓 | 暂不修复 | 保留证据与记录，可随时重新打开，不修改任何文件 |
| 验证修复 | 登记本地测试 | 测试项、原版结果、修复版结果、环境与日志摘要；新版本补丁需单独验证 |

### 1.3 证据优先与可追溯补丁

- **证据回查**：Agent 记录的每条证据都会回到快照中核验。网页证据在响应头或页面内容中匹配，源码证据按片段定位行号；无法唯一匹配时标记为「待确认」，不会当成有效结论。
- **不编造结果**：工具缺失、超时或输出为空时明确记录为「不可用 / 无输出」，模型无法伪造工具事实。
- **长任务可恢复**：任务、步骤与事件落库，Worker 使用租约领取；页面刷新后按事件编号续读 SSE 进度；Worker 中断后任务重新排队。
- **补丁版本化**：每次生成产生新版本（v1、v2…），绑定问题、基线源码版本、差异文件、应用校验结果与验证记录；接受新版本后旧版本自动标记为「已被替代」。

### 1.4 模型接入与积分计费

- **双模型来源**
  - **个人 API**：在设置中填写兼容 OpenAI 协议的 Base URL、模型名与 API Key，Key 由服务端派生密钥加密保存，接口仅返回掩码。个人 API 调用只记录 Token 用量，不扣积分。
  - **内置模型**：由管理员在后台维护，可设置展示名称、模型倍率（积分消耗）与最低会员等级；用户按会员等级选择可用模型，已配置的内置模型支持锁定保护，锁定后禁止编辑、删除与测试连接。
- **积分规则**
  - 新用户注册赠送 **200 积分**（有效期 1 个月）。
  - 每次登录成功奖励 **75 积分**（长期有效）。
  - 每日签到（按北京时间自然日）奖励 **50 积分**，入口位于账号菜单，有效期 1 个月。
  - 内置模型按 Token 消耗积分：`ceil((输入 Token + 输出 Token) / 1000 × 模型倍率)`，倍率范围 `0.01–1000`，最多两位小数。
  - 到期未使用的注册赠送与签到积分在读取账户、签到或消耗前自动扣除；消费时按**先到期先使用**顺序扣减。
  - 内置模型余额为 0 时，发起新任务、Agent 步骤或补丁生成会被直接拦截并提示切换来源或签到，不会自动切换模型来源。
- **用量与明细**：个人页面按任务合并多轮模型调用，默认收起，可展开查看每次调用的模型、Token 与积分消耗；同时提供积分获取明细（来源、状态、到账时间、过期时间、剩余额度）与 Token 热力图、调用趋势。

### 1.5 账号中心与协作能力

- **个人中心 `/profile`**：资料编辑、头像上传（原图不超过 10 MB，支持 PNG/JPEG/WebP/GIF，内置裁剪）、会员等级展示、Token 用量与积分明细。
- **消息中心**：公告通知、未读汇总、一键已读。
- **意见反馈**：用户提交反馈并查看回复；管理员在后台处理与回复。
- **管理后台**：管理内置模型、公告发布与撤回、反馈处理。
- **账号菜单**：聚合个人中心、设置、消息、反馈、主题与语言切换、模型来源切换、每日签到与宠物入口。

### 1.6 界面与交互

- **欢迎页**：近黑背景与猎隼品牌视觉，包含极光、工程网格、颗粒、指针视差与标题流光；点击进入工作台时以猎隼蓝眼为圆心收拢转场。
- **主题体系**：暗色模式 + 冷银仪器风浅色模式（画布 `#eef1f4`、石墨主行动色 `#141c22`、信号青 `#0e7490`），侧栏底部账号卡片统一承载账号与偏好入口。
- **响应式布局**：三栏工作台按 1920 / 1024 / 768–959 / ≤767 断点适配列宽与抽屉；移动端表格自动转为卡片列表，避免横向滚动。
- **国际化**：支持简体中文与英文界面切换；所有字号采用逐断点整数固定字号体系。
- **细节体验**：统一折叠过渡动画、弹窗淡入缩放与焦点陷阱、保险丝确认按钮（4 秒撤销窗口）、移动端技能面板折叠、`scrollbar-gutter: stable` 防抖动等。

### 1.7 像素宠物 Pip

- 登录用户可在账号菜单附近与像素宠物 Pip 互动：抚摸、投喂、玩耍，以及改名、切换表情与四槽位装扮。
- 亲密度由互动收益与每日签到共同累计（签到亲密度自上线日期起计算），等级 Lv.1–Lv.7 逐步解锁新表情、装扮与动作。
- 每日互动存在收益与次数上限，前端会优先拦截超限请求；支持关闭气泡、消息提示、休息与漫游行为。
- 宠物会跟随账号菜单与移动端面板的布局变化自动贴靠，并在接口报错等场景给出反馈。

---

## 2. 核心架构

```
浏览器 (React 19 + Vite + GSAP + CodeMirror)
   │  REST + SSE
   ▼
Caddy ──► FastAPI (api) ──► PostgreSQL 18
              │                  ▲
              │ 任务表 + 租约      │
              ▼                  │
           Worker ───────────────┘
              │ docker run --rm --cap-drop ALL ...
              ▼
       沙箱镜像 (nmap / nuclei / sqlmap / Metasploit / semgrep ...)
```

- **后端**：FastAPI + SQLAlchemy 2 + Alembic；本地默认 SQLite，生产使用 PostgreSQL（连接池支持预热）。
- **前端**：React 19 + React Router 7 + TanStack Query + Vite；代码只读视图使用 CodeMirror，Markdown 经 marked 渲染并由 DOMPurify 清洗。
- **任务执行**：API 与 Worker 可分离部署（Compose）或通过 `VULNHUNTER_INLINE_WORKER=1` 进程内运行；Worker 支持多线程并发与租约续期。
- **沙箱执行**：Docker 模式下容器使用 `--cap-drop ALL`、`--security-opt no-new-privileges`、CPU/内存/PID 限制与临时 `/tmp`；Docker 可用性探测使用 10 秒 TTL 缓存，隧道恢复后无需重启即可识别。Windows 下执行源码类工具时通过 `docker create → docker cp → docker start -a → docker rm -f` 将源码送入容器，避免跨平台 bind mount 失效。

---

## 3. 快速开始（Docker Compose）

前置：Docker Engine / Docker Desktop（Compose v2），可访问模型 API。

```bash
cp .env.example .env
# 至少修改 VULNHUNTER_SECRET_KEY、POSTGRES_PASSWORD、管理员密码

# 1) 构建渗透工具沙箱（镜像较大，首次会安装 Kali 工具链）
docker compose --profile tools build sandbox

# 2) 构建后端与前端并启动
docker compose build
docker compose up -d

# 3) 打开工作台
# http://localhost:8080
```

服务说明：

| 服务 | 作用 |
| --- | --- |
| `postgres` | PostgreSQL 18，持久卷 `pgdata` |
| `migrate` | 启动时执行 `alembic upgrade head` |
| `api` | FastAPI，HTTP 接口与 SSE；挂载 docker.sock 以拉起沙箱容器 |
| `worker` | 同一镜像，独立进程领取审查任务 |
| `web` | Caddy 托管前端静态文件并反代 `/api` |
| `sandbox` | 仅用于构建工具镜像（`--profile tools`） |

默认管理员：`admin@vulnhunter.local` / `admin12345`（以 `.env` 为准，登录后请尽快修改，并在「模型设置」或管理后台配置模型）。

> `api` / `worker` 需要挂载 `/var/run/docker.sock` 才能创建沙箱容器。这等同于把宿主机 Docker 控制权交给服务进程，请只在受控的单机环境中这样部署；多租户场景应改为独立的远程沙箱服务。

---

## 4. 本地开发

环境：Python 3.9+、Node.js 20+。没有 Docker 时应用会降级为「本机工具」模式：缺失的二进制会被标记为不可用，不会伪造结果。

后端（Windows PowerShell）：

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt

# 数据库：默认 SQLite；在 backend/.env 写入下面一行即可切换到 PostgreSQL
# VULNHUNTER_DATABASE_URL=postgresql+psycopg://postgres:123456@localhost:5432/vulnhunter
$env:VULNHUNTER_ALLOW_PRIVATE_TARGETS="1"   # 仅本地演示站点需要
$env:VULNHUNTER_INLINE_WORKER="1"

.\.venv\Scripts\python.exe -m alembic upgrade head
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --reload-dir app --port 8000
```

- `backend/.env` 会在启动时自动加载（已存在的环境变量优先，不会被覆盖）。
- 热重载仅监听 `app` 目录，避免源码工作区文件变动触发重载器崩溃。
- PostgreSQL 需要先创建数据库，例如 `CREATE DATABASE vulnhunter;`。
- 项目根目录的 `start.bat` 可一键启动后端与前端开发服务（Windows）。

前端：

```powershell
cd frontend
npm install
npm run dev          # http://localhost:5173，/api 代理到 8000
```

常用脚本：

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动 Vite 开发服务器 |
| `npm run typecheck` | TypeScript 类型检查（`tsc --noEmit`） |
| `npm run build` | 类型检查并构建生产包到 `dist/` |
| `npm run preview` | 预览生产构建 |

生产构建后，后端可通过 `VULNHUNTER_FRONTEND_DIST=../frontend/dist` 直接托管 SPA。

---

## 5. 使用流程

1. **进入平台**：首次访问先看到欢迎页，点击进入 Agent 工作台；未登录可体验界面，执行操作时跳转登录并在成功后返回原页面。
2. **配置模型来源**：在设置页配置个人 API（OpenAI 兼容 `POST {base_url}/chat/completions`），或由管理员在后台启用内置模型。保存有效的个人配置后默认切换到个人 API；删除个人配置时回退到内置模型。
3. **发起审查**：在 Agent 页面输入目标与说明，选择策略后提交；也可以在「审查任务」中查看历史任务与详情。
4. **查看进度与报告**：任务页实时展示阶段、进度、事件时间线与工具输出；刷新页面不中断任务。问题按风险排序，包含观察事实、潜在影响、待确认条件、修复建议与证据，报告可下载为 Markdown。
5. **关联源码**：在工作台右栏点击「自动关联最新源码」；存在多个源码版本时手动选择，找不到时手动指定文件与起始行，可跳转到源码对应行。
6. **生成补丁**：模型读取问题附近代码或定位相关文件，返回最小改动；后端在独立副本上应用差异并比对哈希，通过后生成 `.patch` 与修复包。
7. **决策与验证**：接受或放弃补丁版本，下载工件，在本地执行回归测试后登记验证结果。补丁列表支持整行点击进入详情，接受补丁后自动关闭弹窗并刷新列表。
8. **账号与积分**：在个人中心查看用量记录、积分获取明细与每日签到；在账号菜单切换主题、语言、模型来源与内置模型；通过消息中心查看公告与反馈回复。

---

## 6. 内置工具清单

沙箱镜像内提供以下工具（`/api/tools` 会返回当前环境实际可用性）：

| 类别 | 工具 |
| --- | --- |
| 信息收集 | `dns_lookup`(dig)、`whois_lookup`、`subfinder`、`amass`、`nmap_service`、`nmap_vuln`、`naabu`、`enum4linux`、`snmpwalk` |
| Web 检查 | `httpx_probe`、`whatweb`、`wafw00f`、`katana`、`nikto`、`nuclei`、`zap_baseline`、`zap_full_scan`、`wapiti`、`gobuster_dir`、`ffuf_fuzz`、`arjun_params`、`curl_headers`、`tls_scan`(testssl.sh)、`ssh_audit`、`wpscan` |
| 漏洞验证 | `sqlmap_scan`、`dalfox_xss`、`commix_scan`、`searchsploit`、`msf_search`、`msf_aux_scan`（仅 auxiliary/scanner）、`hydra_brute`（默认 100 条字典） |
| 源码分析 | `semgrep`、`bandit`、`trivy_fs`、`osv_scanner`、`gitleaks_scan`、`trufflehog_scan` |
| 内置能力 | `passive_web_audit`（响应头/Cookie/CSP/CORS/混合内容/TLS 确定性检查）、`source_grep`、`read_source_file`、`list_source_files`、`record_finding`、`finish_scan` |

所有命令以 argv 数组执行，参数经过类型、域名、端口格式与作用域校验；工具枚举参数支持大小写不敏感匹配与常见别名归一化，无法识别时回退默认值而不中断任务；URL 参数只允许解析到公网地址（`VULNHUNTER_ALLOW_PRIVATE_TARGETS=1` 可放开，仅用于本地演示）。

---

## 7. 安全边界

- **授权**：创建任务必须勾选授权确认；服务端保留该记录。
- **作用域**：目标协议仅限 http/https，禁止 URL 内嵌凭据；每次重定向重新校验主机；默认拒绝内网、回环、链路本地与保留地址。
- **输入**：上传 ZIP 默认限制 50 MB，限制文件数与解压大小，拒绝越界路径、符号链接，跳过二进制与超大文件；不执行上传项目中的任何脚本。ZIP 文件名按 UTF-8 → GBK → GB18030 顺序解码。
- **沙箱**：容器使用 `--cap-drop ALL`、`--security-opt no-new-privileges`、内存/CPU/PID 限制、只读源码挂载与临时 `/tmp`。
- **收敛风险**：sqlmap 固定低等级、不导出数据；Metasploit 仅允许 auxiliary/scanner；hydra 仅做小规模口令强度验证；不执行提权、持久化或拒绝服务测试。
- **凭据**：模型 API Key 加密存储，接口只返回掩码；日志不写密钥、Cookie 值或完整源码；报告与前端按文本渲染用户内容，Markdown 经 DOMPurify 清洗。
- **权限**：管理员身份仅由服务端 `VULNHUNTER_ADMIN_EMAIL` 决定，与会员等级独立；锁定内置模型的管理操作统一返回 403；积分结算使用行锁与唯一回执去重，余额永不为负。
- **账号**：头像上传限制 10 MB 并校验图片格式；密码使用哈希存储；登录令牌由 `SECRET_KEY` 签名。

---

## 8. 主要配置项

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `VULNHUNTER_DATABASE_URL` | 本地 SQLite | 生产使用 `postgresql+psycopg://...` |
| `VULNHUNTER_SECRET_KEY` | 随机（仅开发） | 令牌签名与密钥加密，生产必须固定 |
| `VULNHUNTER_DATA_DIR` | `backend/data` | 上传包、快照、补丁工件与报告 |
| `VULNHUNTER_ADMIN_EMAIL` | `admin@vulnhunter.local` | 管理员账号邮箱，决定后台权限 |
| `VULNHUNTER_ADMIN_PASSWORD` | `admin12345` | 首次启动创建管理员账号的密码 |
| `VULNHUNTER_INLINE_WORKER` | `1` | 是否在 API 进程内启动 Worker（Compose 中为 `0`） |
| `VULNHUNTER_WORKER_CONCURRENCY` | `2` | Worker 内并发消费队列的线程数 |
| `VULNHUNTER_MAX_PENDING_SCANS` | `3` | 单账号同时排队/运行的任务上限 |
| `VULNHUNTER_MAX_PENDING_TOTAL` | `50` | 全站待处理任务上限 |
| `VULNHUNTER_SANDBOX_MODE` | `auto` | `docker` / `local` / `auto` |
| `VULNHUNTER_SANDBOX_IMAGE` | `vulnhunter/sandbox:latest` | 工具镜像 |
| `VULNHUNTER_SANDBOX_NETWORK` | `bridge` | 沙箱容器网络（Compose 为 `vulnhunter-scan`） |
| `VULNHUNTER_ALLOW_PRIVATE_TARGETS` | `0` | 是否允许内网目标 |
| `VULNHUNTER_ENABLE_EXPLOITATION` | `1` | 新任务默认是否允许渗透工具 |
| `VULNHUNTER_MAX_STEPS` | `30` | 单次任务最大 Agent 步骤（创建任务可再调小） |
| `VULNHUNTER_MAX_SCAN_SECONDS` | `900` | 单次任务时间上限 |
| `VULNHUNTER_TOOL_TIMEOUT` | `240` | 单个工具超时秒数 |
| `VULNHUNTER_LLM_TIMEOUT` | `120` | 模型请求超时秒数 |
| `VULNHUNTER_MAX_UPLOAD_MB` | `50` | 上传 ZIP 上限 |
| `VULNHUNTER_MAX_EXTRACT_MB` | `400` | ZIP 解压后总大小上限 |
| `VULNHUNTER_MAX_INDEXED_FILES` | `4000` | 源码索引文件数上限 |
| `VULNHUNTER_MAX_CONCURRENT_PATCHES` | `1` | 同时执行的补丁生成数量 |
| `VULNHUNTER_PG_POOL_SIZE` | `5` | PostgreSQL 常驻连接数（Compose 中为 `15`） |
| `VULNHUNTER_PG_MAX_OVERFLOW` | `10` | PostgreSQL 溢出连接数（Compose 中为 `0`） |
| `VULNHUNTER_PG_POOL_PREWARM` | `1` | 启动时是否预热连接池 |
| `VULNHUNTER_PET_AFFECTION_START_DATE` | `2026-12-19` | Pip 宠物签到亲密度起算日期 |
| `VULNHUNTER_FRONTEND_DIST` | 空 | 指定前端构建目录时由后端托管 SPA |

---

## 9. 测试

```powershell
cd backend
$env:PYTHONPATH="."
.\.venv\Scripts\python.exe tests\smoke_e2e.py
```

离线端到端用例覆盖：管理员登录 → 保存模型配置 → 网页审查（快照、确定性检查、证据回查、SSE 续读）→ 上传源码 → 源码审查（定位真实行号）→ 关联源码 → 生成补丁（独立应用校验、差异、修复包）→ 接受版本 → 登记本地验证 → 统计接口。

如果只想看界面效果，可直接播种演示数据（同样使用本地脆弱站点与桩模型）：

```powershell
.\.venv\Scripts\python.exe tests\seed_demo.py
```

播种后启动后端即可在「工作台」看到演示问题、右栏证据与 v1 补丁。想恢复空白初始状态时，停止后端并删除 `backend/data` 目录即可。

前端检查：

```powershell
cd frontend
npm run typecheck
npm run build
```

---

## 10. 目录结构

```
backend/
  app/
    api/           # auth / account / points / pet / notifications / feedback / admin
                   # projects+sources / scans+SSE / findings+patches / settings / usage
    core/          # 配置、数据库（含连接池预热与旧库补列）、令牌与密钥加密
    services/      # agent、sandbox、tools_registry、web_audit、source_index、evidence、
                   # patch_service、report、llm、targets、model_access、points、
                   # account_center、pet
    worker.py      # 租约领取、并发消费、中断恢复
    main.py        # FastAPI 入口（可托管前端 SPA）
  alembic/         # 数据库迁移（账号中心、积分批次、模型倍率、宠物档案等）
  tests/           # 离线端到端用例与演示数据播种
frontend/
  public/
    brand/         # 猎隼与 VH 品牌素材
    pet/           # Pip 像素宠物表情、装扮、动作图集与 manifest
  src/
    api/           # 请求客户端与类型定义
    pages/         # Agent、工作台、审查任务、源码库、补丁、验证、个人中心、设置
    components/    # 三栏布局、问题面板、补丁差异、弹窗与选择器、账号菜单、
                   # 消息中心、反馈、管理面板、Agent 组件、宠物组件、欢迎页
    lib/           # 上下文、i18n、主题、账号、宠物运行态、Agent 会话、格式化
    styles/        # tokens / typography / redesign / global 与页面主题样式
sandbox/
  Dockerfile       # Kali 工具链 + 字典
docker-compose.yml
start.bat          # Windows 一键启动开发环境
tunnel.bat         # 本地 Docker 隧道辅助脚本
```

---

## 11. 已知边界

- 模型协议仅接入 OpenAI 兼容的 chat completions + JSON 输出；不依赖原生 function calling。
- 本地验证由用户执行，系统只记录结果；独立测试环境（自动「试跑补丁」）留作后续。
- 自动化结论仍需人工确认影响；「补丁可应用」不等于「行为已验证」。
- 未授权或越界目标会被直接拒绝；网页内容按不可信数据处理。
- 内置模型倍率、会员等级与模型锁定由管理员配置；积分费率调整只影响后续调用，不追溯历史消耗。
- Pip 宠物的签到亲密度仅统计 `VULNHUNTER_PET_AFFECTION_START_DATE` 及之后的签到记录，更早的历史签到不计入。
- 演示视频 `VulnHunter-AI.mp4` 体积较大，默认通过 `.gitignore` 排除，不随仓库分发。
