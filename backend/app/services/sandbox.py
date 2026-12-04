from __future__ import annotations

import os
import shutil
import subprocess
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.core.config import settings


@dataclass
class RunResult:
    tool: str
    command: List[str]
    available: bool
    exit_code: Optional[int] = None
    stdout: str = ""
    stderr: str = ""
    duration_ms: int = 0
    sandbox: str = "local"
    note: str = ""
    timed_out: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class Sandbox:
    """Runs allow-listed security tooling either inside Docker or locally.

    Docker mode is the supported deployment path. Local mode exists so the
    product can be developed on a workstation without a container runtime;
    missing binaries are reported as unavailable instead of being faked.
    """

    def __init__(self) -> None:
        self.mode = settings.sandbox_mode
        self._docker_checked: Optional[bool] = None
        self._image_ready: Optional[bool] = None
        self._image_checked_at = 0.0

    # ------------------------------------------------------------------ probing
    def docker_available(self) -> bool:
        if self._docker_checked is not None:
            return self._docker_checked
        if shutil.which("docker") is None:
            self._docker_checked = False
            return False
        try:
            proc = subprocess.run(
                ["docker", "info", "--format", "{{.ServerVersion}}"],
                capture_output=True,
                text=True,
                timeout=10,
            )
            self._docker_checked = proc.returncode == 0
        except Exception:
            self._docker_checked = False
        return self._docker_checked

    def image_available(self) -> bool:
        if not self.docker_available():
            return False
        # 镜像检查要启动 docker CLI，健康/概览接口频繁调用时按 60 秒缓存。
        now = time.monotonic()
        if self._image_ready is not None and now - self._image_checked_at < 60.0:
            return self._image_ready
        try:
            proc = subprocess.run(
                ["docker", "image", "inspect", settings.sandbox_image],
                capture_output=True,
                text=True,
                timeout=15,
            )
            self._image_ready = proc.returncode == 0
        except Exception:
            self._image_ready = False
        self._image_checked_at = now
        return self._image_ready

    def active_mode(self) -> str:
        if self.mode == "local":
            return "local"
        if self.mode == "docker":
            return "docker" if self.docker_available() else "local"
        # auto
        if self.docker_available() and self.image_available():
            return "docker"
        return "local"

    def tool_available(self, binary: str) -> bool:
        mode = self.active_mode()
        if mode == "docker":
            return self.image_available()
        return shutil.which(binary) is not None

    def status(self) -> Dict[str, Any]:
        mode = self.active_mode()
        return {
            "mode": mode,
            "configured_mode": self.mode,
            "docker": self.docker_available(),
            "image": settings.sandbox_image,
            "image_ready": self.image_available(),
            "ready": mode == "docker" or bool(shutil.which("nmap")),
        }

    # ------------------------------------------------------------------ execution
    def run(
        self,
        tool: str,
        binary: str,
        args: List[str],
        workdir: Optional[Path] = None,
        timeout: Optional[int] = None,
        scan_key: str = "",
    ) -> RunResult:
        started = time.monotonic()
        timeout = timeout or settings.tool_timeout_seconds
        mode = self.active_mode()

        if mode == "docker":
            container = "vhx-{}-{}".format((scan_key or "adhoc")[:12], uuid.uuid4().hex[:8])
            cmd: List[str] = [
                "docker",
                "run",
                "--rm",
                "--name",
                container,
                "--network",
                settings.sandbox_network,
                "--cap-drop",
                "ALL",
                "--security-opt",
                "no-new-privileges",
                "--memory",
                "1536m",
                "--cpus",
                "1.0",
                "--pids-limit",
                "512",
                "--tmpfs",
                "/tmp:rw,size=256m",
            ]
            if workdir is not None:
                cmd += ["-v", "{}:/work:ro".format(Path(workdir).resolve().as_posix()), "-w", "/work"]
            cmd += [settings.sandbox_image, binary] + args
            return self._exec(tool, cmd, timeout, started, "docker", container)

        binary_path = shutil.which(binary)
        if binary_path is None:
            return RunResult(
                tool=tool,
                command=[binary] + args,
                available=False,
                sandbox="local",
                duration_ms=int((time.monotonic() - started) * 1000),
                note=(
                    "本机未安装 {}，且未检测到可用的 Docker 沙箱。"
                    "启动方式见 README：docker compose 会提供完整工具链。"
                ).format(binary),
            )
        return self._exec(tool, [binary_path] + args, timeout, started, "local", "")

    def _exec(
        self,
        tool: str,
        cmd: List[str],
        timeout: int,
        started: float,
        mode: str,
        container: str,
    ) -> RunResult:
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=timeout,
                errors="replace",
            )
            duration = int((time.monotonic() - started) * 1000)
            return RunResult(
                tool=tool,
                command=cmd,
                available=True,
                exit_code=proc.returncode,
                stdout=_trim(proc.stdout or ""),
                stderr=_trim(proc.stderr or ""),
                duration_ms=duration,
                sandbox=mode,
            )
        except subprocess.TimeoutExpired:
            if container:
                _kill_container(container)
            return RunResult(
                tool=tool,
                command=cmd,
                available=True,
                exit_code=None,
                duration_ms=int((time.monotonic() - started) * 1000),
                sandbox=mode,
                timed_out=True,
                note="工具执行超过 {} 秒，已终止".format(timeout),
            )
        except FileNotFoundError:
            return RunResult(
                tool=tool,
                command=cmd,
                available=False,
                sandbox=mode,
                note="无法启动 {}".format(cmd[0]),
            )
        except Exception as exc:  # pragma: no cover - defensive
            return RunResult(
                tool=tool,
                command=cmd,
                available=False,
                sandbox=mode,
                note="工具执行失败：{}".format(exc),
            )


def _trim(text: str) -> str:
    limit = settings.tool_output_limit
    if len(text) <= limit:
        return text
    return text[:limit] + "\n…（输出已截断，共 {} 字符）".format(len(text))


def _kill_container(name: str) -> None:
    try:
        subprocess.run(["docker", "kill", name], capture_output=True, timeout=10)
    except Exception:
        pass


sandbox = Sandbox()
