from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from typing import Iterator, Optional

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings

_engine: Optional[Engine] = None
_session_factory: Optional[sessionmaker] = None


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
        session.rollback()
        raise
    finally:
        session.close()


def init_db() -> None:
    from app import models  # noqa: F401  (register mappers)
    from app.models import Base

    Base.metadata.create_all(get_engine())


def session_dependency() -> Iterator[Session]:
    factory = get_session_factory()
    session = factory()
    try:
        yield session
    finally:
        session.close()
