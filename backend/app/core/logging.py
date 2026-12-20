from __future__ import annotations

import logging
import re
import sys
import threading
from datetime import datetime, timedelta
from pathlib import Path

from app.core.config import settings

LOG_FORMAT = "%(asctime)s [%(levelname)s] [%(process)d:%(threadName)s] %(name)s: %(message)s"
DATE_FORMAT = "%Y-%m-%d %H:%M:%S"
LOG_PREFIX = "vulnhunter"

_configured = False
_configure_lock = threading.Lock()


class DailyFileHandler(logging.Handler):
    """按自然日写入 vulnhunter-YYYY-MM-DD.log，跨天自动切换文件并清理过期日志。"""

    def __init__(self, directory: Path, prefix: str = LOG_PREFIX, retention_days: int = 30) -> None:
        super().__init__()
        self.directory = Path(directory)
        self.prefix = prefix
        self.retention_days = max(0, int(retention_days))
        self._stream = None
        self._date = ""
        self._io_lock = threading.Lock()

    def _open_stream(self, day: str):
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self.directory / "{}-{}.log".format(self.prefix, day)
        return path.open("a", encoding="utf-8", buffering=1)

    def _close_stream(self) -> None:
        if self._stream is not None:
            try:
                self._stream.close()
            except OSError:
                pass
            self._stream = None

    def _purge_old(self, today: str) -> None:
        if self.retention_days <= 0:
            return
        try:
            cutoff = datetime.strptime(today, "%Y-%m-%d").date() - timedelta(days=self.retention_days)
        except ValueError:
            return
        pattern = re.compile(r"^{}-(\d{{4}}-\d{{2}}-\d{{2}})\.log$".format(re.escape(self.prefix)))
        for path in self.directory.glob("{}-*.log".format(self.prefix)):
            match = pattern.match(path.name)
            if not match:
                continue
            try:
                day = datetime.strptime(match.group(1), "%Y-%m-%d").date()
            except ValueError:
                continue
            if day < cutoff:
                try:
                    path.unlink()
                except OSError:
                    pass

    def emit(self, record: logging.LogRecord) -> None:
        try:
            day = datetime.now().strftime("%Y-%m-%d")
            with self._io_lock:
                if self._stream is None or day != self._date:
                    self._close_stream()
                    self._stream = self._open_stream(day)
                    self._date = day
                    self._purge_old(day)
                self._stream.write(self.format(record) + "\n")
                self._stream.flush()
        except Exception:  # noqa: BLE001 - 日志输出失败不能影响业务
            self.handleError(record)

    def flush(self) -> None:
        with self._io_lock:
            if self._stream is not None:
                try:
                    self._stream.flush()
                except OSError:
                    pass

    def close(self) -> None:
        with self._io_lock:
            self._close_stream()
        super().close()


def _resolve_level(value: str) -> int:
    level = getattr(logging, (value or "INFO").strip().upper(), logging.INFO)
    return level if isinstance(level, int) else logging.INFO


def setup_logging() -> None:
    """初始化后端日志：控制台 + 按天日志文件，并接管 Uvicorn 服务日志。"""
    global _configured
    with _configure_lock:
        if _configured:
            return
        level = _resolve_level(settings.log_level)
        formatter = logging.Formatter(LOG_FORMAT, datefmt=DATE_FORMAT)

        console = logging.StreamHandler(sys.stdout)
        console.setFormatter(formatter)
        console.setLevel(level)

        daily = DailyFileHandler(
            settings.log_dir,
            prefix=LOG_PREFIX,
            retention_days=settings.log_retention_days,
        )
        daily.setFormatter(formatter)
        daily.setLevel(level)

        root = logging.getLogger()
        root.setLevel(level)
        # 避免热重载或测试中重复挂载同一类处理器。
        if not any(isinstance(handler, DailyFileHandler) for handler in root.handlers):
            root.addHandler(daily)
        if not any(
            isinstance(handler, logging.StreamHandler) and not isinstance(handler, DailyFileHandler)
            for handler in root.handlers
        ):
            root.addHandler(console)

        # Uvicorn 启动/错误日志统一走根日志；访问日志由请求中间件记录，避免重复刷盘。
        for name in ("uvicorn", "uvicorn.error"):
            uvicorn_logger = logging.getLogger(name)
            for handler in list(uvicorn_logger.handlers):
                uvicorn_logger.removeHandler(handler)
            uvicorn_logger.propagate = True
            uvicorn_logger.setLevel(level)
        access_logger = logging.getLogger("uvicorn.access")
        access_logger.handlers = []
        access_logger.propagate = False
        access_logger.disabled = True

        logging.getLogger("vulnhunter").setLevel(level)
        _configured = True
