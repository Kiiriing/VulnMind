# VulnHunter AI

面向开发团队与安全工程师的**自主安全审查工作台**：配置模型 API 后，提交一个网址或一个源码 ZIP，用一句自然语言描述目标，Agent 会在隔离沙箱里调用专业工具完成检查，输出一份**带可核验证据**的问题清单；选中问题后可以关联源码、生成可审阅的补丁版本，并记录本地回归测试结果。

> 只允许对自己拥有授权的目标使用。未授权扫描可能违法。

---

## 1. 它能做什么

| 场景 | 你的操作 | 得到什么 |
| --- | --- | --- |
| 只有网址 | 提交 HTTP/HTTPS 页面，勾选授权 | 网页快照、响应头/Cookie/混合内容等确定性检查结果、Agent 追加的工具结论、执行时间线 |
| 只有源码 | 上传 ZIP | 文件索引、语言分布、覆盖率、静态分析问题，证据定位到真实文件与行号 |
| 网页问题需要修 | 选中问题 → 关联源码 | 自动匹配文件与行号；匹配不到时显示「未定位到源码」并可手动指定 |
| 决定修复 | 生成候选补丁 | 模型给出最小改动 → 在独立副本上校验可应用 → `.patch` + 完整修复包 + 差异记录 |
| 决定暂缓 | 暂不修复 | 保留证据与记录，可随时重新打开，不触发任何文件修改 |
| 验证修复 | 登记本地测试 | 测试项、原版结果、修复版结果、环境、日志摘要；新版本补丁需单独验证 |

右栏「补丁更改记录」按时间倒序展示当前问题的每个版本：谁生成的、改了哪些文件、增删行数、完整差异、应用校验、接受时间、本地验证状态。

## 2. 核心设计

```
浏览器 (React 19 + Vite)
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

- **证据优先**：Agent 记录的每条证据都会回到快照里回查。网页证据在响应头/页面中匹配，源码证据按片段定位行号；匹配不到就标为「待确认」，不会当成有效结论。
- **不编造**：工具缺失、超时或输出为空时，结果会明确写成「不可用/无输出」，模型无法伪造工具事实。
- **长任务可恢复**：任务与事件落库，Worker 用租约领取；刷新页面用事件编号续读 SSE 进度；Worker 中断后任务重新排队，重复补丁由幂等键与版本号约束。
- **补丁可追溯**：每次生成都是新版本，绑定问题、基线源码版本、差异文件、校验结果；接受 v1 后再生成 v2，v1 会标记为「已被新版本替代」。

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
| `api` | FastAPI，HTTP 接口与 SSE；挂载 docker.sock 以便拉起沙箱容器 |
| `worker` | 同一镜像，独立进程领取审查任务 |
| `web` | Caddy 托管前端静态文件并反代 `/api` |
| `sandbox` | 仅用于构建工具镜像（`--profile tools`） |

默认登录：`admin@vulnhunter.local` / `admin12345`（以 `.env` 为准，登录后请先在「模型设置」里配置 API Key 并测试连接）。

> `api` / `worker` 需要挂载 `/var/run/docker.sock` 才能创建沙箱容器。这等同于把宿主机 Docker 控制权交给服务进程，请只在受控的单机环境中这样部署；多租户场景应改为独立的远程沙箱服务。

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
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
```

`backend/.env` 会在启动时自动加载（已存在的环境变量优先，不会被覆盖）；PostgreSQL 需要先创建数据库，例如 `CREATE DATABASE vulnhunter;`。

前端：

```powershell
cd frontend
npm install
npm run dev          # http://localhost:5173，/api 代理到 8000
```

生产构建：`npm run build`，后端可通过 `VULNHUNTER_FRONTEND_DIST=../frontend/dist` 直接托管 SPA。

## 5. 使用流程

1. **模型设置**：填写 Base URL（需兼容 `POST {base_url}/chat/completions`）、模型名、API Key，点「测试连接」。Key 由服务端使用 `SECRET_KEY` 派生密钥加密保存，接口只返回掩码。
2. **新建审查**：选「网址检查」或「源码审查」，写一句目标（例如「检查登录与上传接口是否存在注入和越权」），勾选授权。可关闭「允许渗透工具」只做被动检查与静态分析。
3. **看进度**：任务页实时显示阶段、进度、事件时间线、每次工具的命令与输出；刷新页面不中断任务。
4. **读报告**：问题按风险排序，每条包含观察事实、潜在影响、待确认条件、修复建议和证据；报告可下载为 Markdown。
5. **关联源码**：在右栏点「自动关联最新源码」；找不到时手动指定文件与起始行。成功后可跳转到源码对应行。
6. **生成补丁**：模型读取问题附近代码，返回最小改动；后端在独立副本上应用差异并比对哈希，通过后生成 `.patch` 与修复包。
7. **决策与验证**：接受或放弃版本，下载工件，在本地跑同一项回归测试后登记结果。

## 6. 工具清单

沙箱镜像内提供以下工具（`/api/tools` 会返回当前环境实际可用性）：

| 类别 | 工具 |
| --- | --- |
| 信息收集 | `dns_lookup`(dig)、`whois_lookup`、`subfinder`、`amass`、`nmap_service`、`nmap_vuln`、`naabu`、`enum4linux`、`snmpwalk` |
| Web 检查 | `httpx_probe`、`whatweb`、`wafw00f`、`katana`、`nikto`、`nuclei`、`zap_baseline`、`zap_full_scan`、`wapiti`、`gobuster_dir`、`ffuf_fuzz`、`arjun_params`、`curl_headers`、`tls_scan`(testssl.sh)、`ssh_audit`、`wpscan` |
| 漏洞验证 | `sqlmap_scan`、`dalfox_xss`、`commix_scan`、`searchsploit`、`msf_search`、`msf_aux_scan`（仅 auxiliary/scanner）、`hydra_brute`（默认 100 条字典） |
| 源码分析 | `semgrep`、`bandit`、`trivy_fs`、`osv_scanner`、`gitleaks_scan`、`trufflehog_scan` |
| 内置能力 | `passive_web_audit`（响应头/Cookie/CSP/CORS/混合内容/TLS 确定性检查）、`source_grep`、`read_source_file`、`list_source_files`、`record_finding`、`finish_scan` |

所有命令以 argv 数组执行，参数经过类型、域名、端口格式与作用域校验；URL 参数只允许解析到公网地址（`VULNHUNTER_ALLOW_PRIVATE_TARGETS=1` 可放开，仅用于本地演示）。

## 7. 安全边界

- **授权**：创建任务必须勾选授权确认；服务端保留该记录。
- **作用域**：目标协议仅限 http/https，禁止 URL 内嵌凭据；每次重定向重新校验主机；默认拒绝内网、回环、链路本地与保留地址。
- **输入**：ZIP 限制文件数与解压大小，拒绝越界路径、符号链接，跳过二进制与超大文件；不执行上传项目中的任何脚本。
- **沙箱**：容器使用 `--cap-drop ALL`、`--security-opt no-new-privileges`、内存/CPU/PID 限制、只读源码挂载与临时 `/tmp`。
- **收敛风险**：sqlmap 固定低等级、不导出数据；Metasploit 仅允许 auxiliary/scanner；hydra 仅做小规模口令强度验证；不执行提权、持久化或拒绝服务测试。
- **凭据**：API Key 加密存储，日志不写密钥、Cookie 值或完整源码；报告与前端按文本渲染用户内容，Markdown 经 DOMPurify 清洗。

## 8. 主要配置项

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `VULNHUNTER_DATABASE_URL` | 本地 SQLite | 生产使用 `postgresql+psycopg://...` |
| `VULNHUNTER_SECRET_KEY` | 随机（仅开发） | 令牌签名与密钥加密，生产必须固定 |
| `VULNHUNTER_DATA_DIR` | `backend/data` | 上传包、快照、补丁工件与报告 |
| `VULNHUNTER_INLINE_WORKER` | `1` | 是否在 API 进程内启动 Worker（Compose 中设为 0） |
| `VULNHUNTER_SANDBOX_MODE` | `auto` | `docker` / `local` / `auto` |
| `VULNHUNTER_SANDBOX_IMAGE` | `vulnhunter/sandbox:latest` | 工具镜像 |
| `VULNHUNTER_SANDBOX_NETWORK` | `bridge` | 沙箱容器网络（Compose 为 `vulnhunter-scan`） |
| `VULNHUNTER_ALLOW_PRIVATE_TARGETS` | `0` | 是否允许内网目标 |
| `VULNHUNTER_MAX_STEPS` | `30` | 单次任务最大 Agent 步骤（创建任务可再调小） |
| `VULNHUNTER_MAX_SCAN_SECONDS` | `900` | 单次任务时间上限 |
| `VULNHUNTER_TOOL_TIMEOUT` | `240` | 单个工具超时秒数 |
| `VULNHUNTER_MAX_UPLOAD_MB` | `50` | 上传 ZIP 上限 |

## 9. 测试

```powershell
cd backend
$env:PYTHONPATH="."
.\.venv\Scripts\python.exe tests\smoke_e2e.py
```

离线端到端用例覆盖：管理员登录 → 保存模型配置 → 网页审查（快照、确定性检查、证据回查、SSE 续读）→ 上传源码 → 源码审查（定位真实行号）→ 关联源码 → 生成补丁（独立应用校验、差异、修复包）→ 接受版本 → 登记本地验证 → 统计接口。用例内置一个脆弱的本地站点与 OpenAI 兼容桩服务，不需要真实模型。

如果只想看界面效果，可直接播种演示数据（同样使用本地脆弱站点与桩模型）：

```powershell
.\.venv\Scripts\python.exe tests\seed_demo.py
```

播种后启动后端即可在「工作台」看到 10 条问题、右栏证据与 v1 补丁。想恢复空白初始状态时，停止后端并删除 `backend/data` 目录即可。

前端：

```powershell
cd frontend
npx tsc --noEmit
npm run build
```

## 10. 目录结构

```
backend/
  app/
    api/           # auth / projects+sources / scans+SSE / findings+patches / settings
    core/          # 配置、数据库、令牌与密钥加密
    services/      # agent、sandbox、tools_registry、web_audit、source_index、
                   # evidence、patch_service、report、llm、targets
    worker.py      # 租约领取、中断恢复
    main.py        # FastAPI 入口（可托管前端 SPA）
  alembic/         # 迁移
  tests/           # 离线端到端用例
frontend/
  src/
    pages/         # 工作台、Agent、审查任务、源码库、补丁、验证、个人页、设置
    components/    # 三栏布局、问题面板、补丁差异、CodeMirror 只读视图、登录组件
sandbox/
  Dockerfile       # Kali 工具链 + 字典
docker-compose.yml
```

## 11. 已知边界

- 首版只接入一种模型协议（OpenAI 兼容 chat completions + JSON 输出）；不依赖原生 function calling。
- 本地验证由用户执行，系统只记录结果；独立测试环境（自动「试跑补丁」）留作后续。
- 自动化结论仍需人工确认影响；「补丁可应用」不等于「行为已验证」。
- 未授权或越界目标会被直接拒绝；网页内容按不可信数据处理。
