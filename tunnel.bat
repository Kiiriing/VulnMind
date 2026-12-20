@echo off
setlocal
chcp 65001 >nul
title VH-TUNNEL - 服务器 Docker 隧道

set "SSH_TARGET=root@103.236.87.220"
set "SSH_PORT=31685"

echo ============================================================
echo   Docker 隧道：127.0.0.1:2375 -^> 服务器 127.0.0.1:2375
echo   断线后自动重连，关闭本窗口即断开
echo ============================================================

:loop
echo [%date% %time%] 正在建立隧道...
ssh -N -T ^
    -o ExitOnForwardFailure=yes ^
    -o ServerAliveInterval=20 ^
    -o ServerAliveCountMax=3 ^
    -o StrictHostKeyChecking=accept-new ^
    -o ConnectTimeout=15 ^
    -L 2375:127.0.0.1:2375 %SSH_TARGET% -p %SSH_PORT%

echo [%date% %time%] 隧道已断开（退出码 %errorlevel%），5 秒后重连
timeout /t 5 /nobreak >nul
goto loop
