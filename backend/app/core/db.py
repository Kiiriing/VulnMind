from __future__ import annotations

import logging
import sqlite3
from contextlib import contextmanager
from typing import Iterator, Optional

from sqlalchemy import create_engine, event, inspect
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings

_engine: Optional[Engine] = None
_session_factory: Optional[sessionmaker] = None
logger = logging.getLogger(__name__)


@event.listens_for(Engine, "connect")
def _sqlite_pragmas(dbapi_connection, connection_record) -> None:
    if isinstance(dbapi_connection, sqlite3.Connection):
        cursor = dbapi_connection.cursor()
        # WAL 允许多个读事务与单个写事务并行；synchronous=NORMAL 在 WAL 下仍能保证崩溃一致性，
        # 同时显著减少每次提交的 fsync 开销。
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout={}".format(settings.db_busy_timeout_ms))
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA temp_store=MEMORY")
        cursor.close()


def get_engine() -> Engine:
    global _engine, _session_factory
    if _engine is None:
        url = settings.database_url
        connect_args = {}
        engine_kwargs = {"pool_pre_ping": True, "future": True}
        if url.startswith("sqlite"):
            connect_args = {"check_same_thread": False}
            # 写事务串行、读事务并发，连接数不宜过大；限制池大小可避免连接堆积放大锁竞争。
            # 内存库使用 SingletonThreadPool，不支持 pool_size/max_overflow 参数。
            if ":memory:" not in url:
                engine_kwargs.update({"pool_size": 5, "max_overflow": 5, "pool_timeout": 30})
        elif url.startswith("postgresql"):
            # 固定连接预算，减少高并发突发时反复新建 PostgreSQL 连接的开销。
            engine_kwargs.update(
                {
                    "pool_size": settings.pg_pool_size,
                    "max_overflow": settings.pg_max_overflow,
                    "pool_timeout": settings.pg_pool_timeout,
                    "pool_recycle": 1800,
                }
            )
        _engine = create_engine(url, connect_args=connect_args, **engine_kwargs)
        _session_factory = sessionmaker(bind=_engine, autoflush=False, expire_on_commit=False, future=True)
    return _engine


def get_session_factory() -> sessionmaker:
    get_engine()
    assert _session_factory is not None
    return _session_factory


@contextmanager
def session_scope() -> Iterator[Session]:
    factory = get_session_factory()
    session = factory()
    try:
        yield session
        session.commit()
    except Exception:
        try:
            session.rollback()
        except Exception:
            # 数据库重启时连接可能已断开，回滚失败不能掩盖原始业务异常。
            logger.debug("数据库回滚失败（连接可能已断开）", exc_info=True)
        raise
    finally:
        try:
            session.close()
        except Exception:
            logger.debug("数据库会话关闭失败", exc_info=True)


def prewarm_pool() -> None:
    """PostgreSQL 启动时同时借出目标数量连接再归还，避免首轮并发临时建连。"""
    if not settings.database_url.startswith("postgresql"):
        return
    if not settings.pg_pool_prewarm:
        return
    # 只预热会保留在池中的常驻连接，避免溢出连接归还后被释放。
    target = settings.pg_pool_size
    if target <= 0:
        return
    import time

    engine = get_engine()
    started = time.perf_counter()
    connections = []
    error: Optional[str] = None
    try:
        for _ in range(target):
            connections.append(engine.connect())
    except Exception as exc:  # noqa: BLE001
        error = str(exc)
        raise
    finally:
        for connection in connections:
            connection.close()
        elapsed_ms = (time.perf_counter() - started) * 1000
        pool = getattr(engine, "pool", None)
        idle = None
        if pool is not None and hasattr(pool, "checkedin"):
            try:
                idle = pool.checkedin()
            except Exception:  # noqa: BLE001
                idle = None
        if error:
            logger.warning(
                "PostgreSQL 连接池预热失败：target=%s idle_after=%s elapsed_ms=%.1f error=%s",
                target,
                idle,
                elapsed_ms,
                error,
            )
        else:
            logger.info(
                "PostgreSQL 连接池预热完成：target=%s idle_after=%s elapsed_ms=%.1f",
                target,
                idle,
                elapsed_ms,
            )


def init_db() -> None:
    from app import models  # noqa: F401  (register mappers)
    from app.models import Base

    engine = get_engine()
    Base.metadata.create_all(engine)
    _ensure_user_avatar_column(engine)
    _ensure_platform_model_rate_column(engine)
    _ensure_platform_model_lock_column(engine)
    _ensure_token_usage_detail_columns(engine)


def _ensure_user_avatar_column(engine: Engine) -> None:
    """为已存在的库补齐 users.avatar 列（create_all 不会修改旧表）。"""
    dialect = engine.dialect.name
    if dialect == "sqlite":
        with engine.begin() as conn:
            columns = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(users)")}
            if "avatar" not in columns:
                conn.exec_driver_sql("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")
        return
    if dialect == "postgresql":
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT NOT NULL DEFAULT ''"
            )
        return
    inspector = inspect(engine)
    if "users" in inspector.get_table_names():
        columns = {column["name"] for column in inspector.get_columns("users")}
        if "avatar" not in columns:
            with engine.begin() as conn:
                conn.exec_driver_sql("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")


def _ensure_platform_model_rate_column(engine: Engine) -> None:
    """模型费率需要保存最多两位小数，兼容旧库将整数列升级为浮点列。"""
    dialect = engine.dialect.name
    if dialect == "sqlite":
        with engine.begin() as conn:
            columns = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(platform_models)")}
            if "points_per_1k" not in columns:
                conn.exec_driver_sql(
                    "ALTER TABLE platform_models ADD COLUMN points_per_1k REAL NOT NULL DEFAULT 1"
                )
        return
    if dialect == "postgresql":
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "ALTER TABLE platform_models ADD COLUMN IF NOT EXISTS points_per_1k DOUBLE PRECISION NOT NULL DEFAULT 1"
            )
            data_type = conn.exec_driver_sql(
                "SELECT data_type FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = 'platform_models' "
                "AND column_name = 'points_per_1k'"
            ).scalar()
            if data_type and data_type != "double precision":
                conn.exec_driver_sql(
                    "ALTER TABLE platform_models ALTER COLUMN points_per_1k "
                    "TYPE DOUBLE PRECISION USING points_per_1k::double precision"
                )
        return


def _ensure_platform_model_lock_column(engine: Engine) -> None:
    """为旧库补充锁定列，并把补列前已存在的内置模型标记为锁定。"""
    dialect = engine.dialect.name
    if dialect == "postgresql":
        with engine.begin() as conn:
            exists = conn.exec_driver_sql(
                "SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = 'platform_models' "
                "AND column_name = 'is_locked'"
            ).scalar()
            if not exists:
                conn.exec_driver_sql(
                    "ALTER TABLE platform_models ADD COLUMN is_locked BOOLEAN NOT NULL DEFAULT FALSE"
                )
                conn.exec_driver_sql("UPDATE platform_models SET is_locked = TRUE")
        return
    if dialect == "sqlite":
        with engine.begin() as conn:
            columns = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(platform_models)")}
            if "is_locked" not in columns:
                conn.exec_driver_sql(
                    "ALTER TABLE platform_models ADD COLUMN is_locked BOOLEAN NOT NULL DEFAULT 0"
                )
                conn.exec_driver_sql("UPDATE platform_models SET is_locked = 1")
        return


def _ensure_token_usage_detail_columns(engine: Engine) -> None:
    """为已存在的库补齐 token_usage 的来源与积分消耗列。"""
    dialect = engine.dialect.name
    if dialect == "postgresql":
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "ALTER TABLE token_usage ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT ''"
            )
            conn.exec_driver_sql(
                "ALTER TABLE token_usage ADD COLUMN IF NOT EXISTS points_cost INTEGER NOT NULL DEFAULT 0"
            )
        return
    if dialect == "sqlite":
        with engine.begin() as conn:
            columns = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(token_usage)")}
            if "source" not in columns:
                conn.exec_driver_sql(
                    "ALTER TABLE token_usage ADD COLUMN source VARCHAR(20) NOT NULL DEFAULT ''"
                )
            if "points_cost" not in columns:
                conn.exec_driver_sql(
                    "ALTER TABLE token_usage ADD COLUMN points_cost INTEGER NOT NULL DEFAULT 0"
                )


def session_dependency() -> Iterator[Session]:
    factory = get_session_factory()
    session = factory()
    try:
        yield session
    finally:
        session.close()
