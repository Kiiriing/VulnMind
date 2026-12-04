@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
title VulnHunter AI 一键启动
cd /d "%~dp0"

set "ROOT=%~dp0"
set "SSH_TARGET=root@103.236.87.220"
set "SSH_PORT=31685"
set "DOCKER_HOST=tcp://127.0.0.1:2375"
set "VULNHUNTER_SANDBOX_MODE=docker"
set "VULNHUNTER_SANDBOX_NETWORK=bridge"
set "VULNHUNTER_INLINE_WORKER=1"

echo ============================================================
echo   VulnHunter AI 本地一键启动
echo   隧道: ssh -L 2375 -^> 服务器 Docker
echo   后端: http://localhost:8000
echo   前端: http://localhost:5173
echo ============================================================
echo.

rem ---------- 0. 环境检查 ----------
where docker >nul 2>&1
if errorlevel 1 (
    if exist "D:\Docker_CLI\docker.exe" (
        set "PATH=D:\Docker_CLI;!PATH!"
        echo [检查] 使用 D:\Docker_CLI\docker.exe
    ) else (
        echo [错误] 找不到 docker 命令，请确认 D:\Docker_CLI\docker.exe 存在
        pause
        exit /b 1
    )
)

if not exist "%ROOT%backend\.venv\Scripts\python.exe" (
    echo [错误] 缺少后端虚拟环境：%ROOT%backend\.venv
    echo        请先在 backend 下执行 python -m venv .venv 并安装依赖
    pause
    exit /b 1
)

rem ---------- 1. SSH 隧道 ----------
echo [1/4] 启动 SSH 隧道，请在弹出的窗口输入服务器密码...
start "VH-TUNNEL" cmd /k ssh -N -L 2375:127.0.0.1:2375 %SSH_TARGET% -p %SSH_PORT%

echo        等待隧道 127.0.0.1:2375 就绪...
set /a TRIES=0
:WAIT_TUNNEL
set /a TRIES+=1
powershell -NoProfile -Command "try{$c=New-Object Net.Sockets.TcpClient;$c.Connect('127.0.0.1',2375);$c.Close();exit 0}catch{exit 1}" >nul 2>&1
if not errorlevel 1 goto :TUNNEL_OK
if !TRIES! GEQ 60 (
    echo [错误] 隧道 60 秒内未就绪，请检查 VH-TUNNEL 窗口（密码错误或网络不通）
    pause
    exit /b 1
)
timeout /t 2 /nobreak >nul
goto :WAIT_TUNNEL

:TUNNEL_OK
docker info --format "{{.ServerVersion}}" >nul 2>&1
if errorlevel 1 (
    echo [错误] 端口已通但 Docker daemon 无响应
    pause
    exit /b 1
)
for /f %%v in ('docker info --format "{{.ServerVersion}}"') do echo        隧道就绪，Docker 服务器版本 %%v
docker image inspect vulnhunter/sandbox:latest >nul 2>&1
if errorlevel 1 (
    echo [警告] 服务器上还没有沙箱镜像，工具类功能会降级
) else (
    echo        沙箱镜像 vulnhunter/sandbox:latest 已就绪
)

rem ---------- 2. 数据库迁移 ----------
echo [2/4] 执行数据库迁移...
pushd "%ROOT%backend"
".venv\Scripts\python.exe" -m alembic upgrade head
if errorlevel 1 (
    echo [错误] 数据库迁移失败
    popd
    pause
    exit /b 1
)
popd
echo        迁移完成

rem ---------- 3. 后端 ----------
echo [3/4] 启动后端 API...
start "VH-API" /D "%ROOT%backend" cmd /k ".venv\Scripts\python.exe -m uvicorn app.main:app --reload --reload-dir app --port 8000"

echo        等待 API 就绪...
set /a API_TRIES=0
:WAIT_API
set /a API_TRIES+=1
powershell -NoProfile -Command "try{Invoke-WebRequest -Uri 'http://127.0.0.1:8000/api/health' -UseBasicParsing -TimeoutSec 3 | Out-Null;exit 0}catch{exit 1}" >nul 2>&1
if not errorlevel 1 goto :API_OK
if !API_TRIES! GEQ 60 (
    echo [警告] API 60 秒内未响应，请查看 VH-API 窗口
    goto :START_WEB
)
timeout /t 2 /nobreak >nul
goto :WAIT_API

:API_OK
echo        API 已就绪

rem ---------- 4. 前端 ----------
:START_WEB
echo [4/4] 启动前端 Web...
if not exist "%ROOT%frontend\node_modules" (
    echo        首次运行，安装前端依赖...
    pushd "%ROOT%frontend"
    call npm install
    popd
)
start "VH-WEB" /D "%ROOT%frontend" cmd /k npm run dev

timeout /t 5 /nobreak >nul
start "" http://localhost:5173

echo.
echo ============================================================
echo  已启动：
echo    前端  http://localhost:5173
echo    后端  http://localhost:8000/api/health
echo    账号  admin@vulnhunter.local / admin12345
echo  首次使用请到「模型设置」配置 API Key 并测试连接
echo  关闭 VH-TUNNEL 窗口即断开服务器 Docker
echo ============================================================
pause
