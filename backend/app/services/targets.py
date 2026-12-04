from __future__ import annotations

import ipaddress
import socket
from dataclasses import dataclass
from typing import List, Optional, Tuple
from urllib.parse import urlsplit, urlunsplit

from app.core.config import settings


class TargetRejected(ValueError):
    pass


@dataclass
class Target:
    url: str
    scheme: str
    host: str
    port: int
    resolved_ips: List[str]


def _is_public_ip(value: str) -> bool:
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return False
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def normalize_url(raw: str) -> str:
    value = (raw or "").strip()
    if not value:
        raise TargetRejected("请输入目标网址")
    if "://" not in value:
        value = "https://" + value
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https"):
        raise TargetRejected("仅支持 http / https 协议")
    if not parts.hostname:
        raise TargetRejected("网址缺少主机名")
    if parts.username or parts.password:
        raise TargetRejected("网址不能包含账号密码")
    netloc = parts.hostname
    if parts.port:
        netloc = "{}:{}".format(netloc, parts.port)
    return urlunsplit((parts.scheme, netloc, parts.path or "/", parts.query, ""))


def resolve_target(raw: str, allow_private: Optional[bool] = None) -> Target:
    url = normalize_url(raw)
    parts = urlsplit(url)
    host = parts.hostname or ""
    scheme = parts.scheme
    port = parts.port or (443 if scheme == "https" else 80)
    allow_private = settings.allow_private_targets if allow_private is None else allow_private

    if host in ("localhost",) or host.endswith(".local") or host.endswith(".internal"):
        if not allow_private:
            raise TargetRejected("目标属于内网地址，默认禁止访问")

    if _is_literal_ip(host):
        if not _is_public_ip(host) and not allow_private:
            raise TargetRejected("目标 IP 属于内网或保留地址，默认禁止访问")
        return Target(url=url, scheme=scheme, host=host, port=port, resolved_ips=[host])

    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise TargetRejected("域名解析失败：{}".format(exc))

    ips = sorted({info[4][0] for info in infos})
    if not ips:
        raise TargetRejected("域名没有解析结果")
    if not allow_private:
        for ip in ips:
            if not _is_public_ip(ip):
                raise TargetRejected("域名解析到内网地址 {}，默认禁止访问".format(ip))
    return Target(url=url, scheme=scheme, host=host, port=port, resolved_ips=ips)


def _is_literal_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def scope_host(url: str) -> Tuple[str, int]:
    target = resolve_target(url)
    return target.host, target.port


def ensure_same_scope(root_url: str, candidate: str) -> str:
    """Keep redirects/tool targets on the authorised host."""
    root = resolve_target(root_url)
    candidate_url = normalize_url(candidate)
    parts = urlsplit(candidate_url)
    host = (parts.hostname or "").lower()
    if host != root.host.lower():
        raise TargetRejected("重定向或子目标超出授权主机范围：{}".format(host))
    resolve_target(candidate_url)
    return candidate_url
