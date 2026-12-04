from __future__ import annotations

import re
import socket
import ssl
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlsplit

import httpx

from app.services.targets import resolve_target

MAX_BODY = 500_000
USER_AGENT = "VulnHunter-AI/0.1 (+authorised security assessment)"
MAX_REDIRECTS = 3

_MIXED_RE = re.compile(
    r"""(?:src|href|action)\s*=\s*["'](http://[^"'>\s]+)["']""",
    re.IGNORECASE,
)
_PASSWORD_GET_RE = re.compile(
    r"""<form[^>]*method\s*=\s*["']?get["']?[^>]*>.*?<input[^>]*type\s*=\s*["']?password""",
    re.IGNORECASE | re.DOTALL,
)


def _client() -> httpx.Client:
    return httpx.Client(
        follow_redirects=False,
        timeout=httpx.Timeout(25.0, connect=10.0),
        verify=False,
        headers={"User-Agent": USER_AGENT, "Accept": "text/html,application/xhtml+xml,*/*"},
    )


def fetch_snapshot(url: str) -> Dict[str, Any]:
    """Fetch a page with hop-by-hop scope validation; returns a serialisable snapshot."""
    target = resolve_target(url)
    current = target.url
    hops: List[Dict[str, Any]] = []
    response: Optional[httpx.Response] = None

    with _client() as client:
        for _ in range(MAX_REDIRECTS + 1):
            response = client.get(current)
            location = response.headers.get("location", "")
            hops.append({"url": current, "status": response.status_code})
            if response.is_redirect and location:
                current = resolve_target(urljoin(current, location)).url
                continue
            break

    assert response is not None
    raw = response.content or b""
    text = raw.decode(response.encoding or "utf-8", errors="replace")
    headers = {key.lower(): value for key, value in response.headers.items()}
    return {
        "requested_url": target.url,
        "final_url": str(response.url),
        "status_code": response.status_code,
        "headers": headers,
        "body": text[:MAX_BODY],
        "body_truncated": len(text) > MAX_BODY,
        "body_bytes": len(raw),
        "hops": hops,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "tls": _tls_info(url) if urlsplit(target.url).scheme == "https" else None,
    }


def _tls_info(url: str) -> Dict[str, Any]:
    parts = urlsplit(url)
    host = parts.hostname or ""
    port = parts.port or 443
    info: Dict[str, Any] = {"checked": True, "host": host, "port": port}
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    try:
        with socket.create_connection((host, port), timeout=10) as sock:
            with context.wrap_socket(sock, server_hostname=host) as tls_sock:
                info["protocol"] = tls_sock.version()
                cert = tls_sock.getpeercert(binary_form=False) or {}
                if not cert:
                    der = tls_sock.getpeercert(binary_form=True) or b""
                    info["certificate_present"] = bool(der)
                else:
                    info["subject"] = _flatten_name(cert.get("subject", ()))
                    info["issuer"] = _flatten_name(cert.get("issuer", ()))
                    info["not_after"] = cert.get("notAfter")
                    info["self_signed"] = info.get("subject") == info.get("issuer")
    except Exception as exc:
        info["error"] = str(exc)
    return info


def _flatten_name(items: Any) -> str:
    try:
        parts = []
        for group in items:
            for key, value in group:
                parts.append("{}={}".format(key, value))
        return ", ".join(parts)
    except Exception:
        return ""


def audit_snapshot(snapshot: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Deterministic checks over a stored snapshot. Every item carries real evidence."""
    url = snapshot.get("final_url") or snapshot.get("requested_url") or ""
    parts = urlsplit(url)
    headers = {str(k).lower(): str(v) for k, v in (snapshot.get("headers") or {}).items()}
    body = snapshot.get("body") or ""
    findings: List[Dict[str, Any]] = []

    def add(
        title: str,
        severity: str,
        category: str,
        summary: str,
        impact: str,
        remediation: str,
        evidence: List[Dict[str, Any]],
        conditions: Optional[List[str]] = None,
        confidence: float = 0.9,
    ) -> None:
        findings.append(
            {
                "title": title,
                "severity": severity,
                "category": category,
                "summary": summary,
                "impact": impact,
                "remediation": remediation,
                "conditions": conditions or [],
                "evidence": evidence,
                "confidence": confidence,
                "location": url,
            }
        )

    if parts.scheme == "http":
        add(
            title="站点未启用 HTTPS",
            severity="high",
            category="transport",
            summary="目标通过明文 HTTP 提供页面，响应内容可被链路上任意节点读取或篡改。",
            impact="登录凭据、会话 Cookie 和业务数据在传输过程中可能被窃取或注入。",
            remediation="部署有效的 TLS 证书，将全部 HTTP 请求 301 跳转到 HTTPS，并启用 HSTS。",
            evidence=[{"kind": "http", "url": url, "snippet": url, "verified": True}],
        )
    else:
        if "strict-transport-security" not in headers:
            add(
                title="缺少 HSTS 响应头",
                severity="medium",
                category="headers",
                summary="HTTPS 页面未返回 Strict-Transport-Security，浏览器无法阻止后续的明文降级访问。",
                impact="首次访问或子链路上的降级攻击仍可能发生。",
                remediation="添加 Strict-Transport-Security: max-age=31536000; includeSubDomains。",
                evidence=[{"kind": "http", "url": url, "snippet": "未发现 strict-transport-security 响应头", "verified": True}],
                confidence=0.95,
            )

    csp = headers.get("content-security-policy")
    if not csp:
        add(
            title="缺少内容安全策略（CSP）",
            severity="medium",
            category="headers",
            summary="页面未设置 Content-Security-Policy，浏览器不会限制外部脚本与内联脚本来源。",
            impact="一旦存在注入点，攻击者更容易执行任意脚本并窃取会话。",
            remediation="配置最小可用的 CSP，至少限制 script-src 与 object-src，并逐步移除 unsafe-inline。",
            evidence=[{"kind": "http", "url": url, "snippet": "未发现 content-security-policy 响应头", "verified": True}],
            confidence=0.85,
        )

    xfo = headers.get("x-frame-options", "")
    if not xfo and "frame-ancestors" not in (csp or ""):
        add(
            title="页面可被第三方站点嵌入",
            severity="medium",
            category="headers",
            summary="响应未设置 X-Frame-Options，CSP 中也没有 frame-ancestors 限制。",
            impact="攻击者可构造点击劫持页面，诱导用户在已登录状态下执行敏感操作。",
            remediation="设置 X-Frame-Options: DENY，或在 CSP 中声明 frame-ancestors 'self'。",
            evidence=[{"kind": "http", "url": url, "snippet": "未发现 x-frame-options / frame-ancestors", "verified": True}],
            confidence=0.85,
        )

    if "x-content-type-options" not in headers:
        add(
            title="缺少 X-Content-Type-Options",
            severity="low",
            category="headers",
            summary="浏览器可能对响应做 MIME 嗅探，把非脚本内容当作脚本执行。",
            impact="在存在上传或静态资源反射时，可能扩大 XSS 影响面。",
            remediation="添加 X-Content-Type-Options: nosniff。",
            evidence=[{"kind": "http", "url": url, "snippet": "未发现 x-content-type-options 响应头", "verified": True}],
            confidence=0.9,
        )

    if "referrer-policy" not in headers:
        add(
            title="缺少 Referrer-Policy",
            severity="low",
            category="headers",
            summary="页面未限制 Referer 头，完整的站内地址可能泄露给第三方资源。",
            impact="带敏感参数的 URL 可能通过 Referer 泄露到外部域名。",
            remediation="添加 Referrer-Policy: strict-origin-when-cross-origin。",
            evidence=[{"kind": "http", "url": url, "snippet": "未发现 referrer-policy 响应头", "verified": True}],
            confidence=0.85,
        )

    if "permissions-policy" not in headers:
        add(
            title="缺少 Permissions-Policy",
            severity="low",
            category="headers",
            summary="浏览器能力（摄像头、麦克风、地理位置）未被策略限制。",
            impact="被嵌入或被注入的脚本可直接调用设备能力。",
            remediation="添加 Permissions-Policy，按业务需要关闭 camera / microphone / geolocation。",
            evidence=[{"kind": "http", "url": url, "snippet": "未发现 permissions-policy 响应头", "verified": True}],
            confidence=0.8,
        )

    server = headers.get("server", "")
    powered = headers.get("x-powered-by", "")
    if re.search(r"\d+\.\d+", server) or powered:
        detail = "Server: {}".format(server) if server else "X-Powered-By: {}".format(powered)
        add(
            title="响应头暴露组件版本",
            severity="low",
            category="information-disclosure",
            summary="响应头暴露了服务器或框架的具体版本，便于攻击者匹配公开漏洞。",
            impact="降低攻击成本，但不直接构成可利用漏洞。",
            remediation="移除 Server / X-Powered-By 中的版本细节，或在反向代理层统一覆盖。",
            evidence=[{"kind": "http", "url": url, "snippet": detail, "verified": True}],
            confidence=0.95,
        )

    for raw_cookie in _split_header_values(headers.get("set-cookie", "")):
        name = raw_cookie.split("=", 1)[0].strip() or "cookie"
        missing = []
        if "secure" not in raw_cookie.lower() and parts.scheme == "https":
            missing.append("Secure")
        if "httponly" not in raw_cookie.lower():
            missing.append("HttpOnly")
        if "samesite" not in raw_cookie.lower():
            missing.append("SameSite")
        if missing:
            add(
                title="Cookie {} 缺少安全属性".format(name),
                severity="medium",
                category="cookies",
                summary="Cookie「{}」缺少 {} 属性。".format(name, " / ".join(missing)),
                impact="脚本或跨站请求可能读取或携带该 Cookie，导致会话劫持或 CSRF。",
                remediation="为会话 Cookie 设置 Secure、HttpOnly 与 SameSite=Lax（或 Strict）。",
                evidence=[
                    {
                        "kind": "http",
                        "url": url,
                        "header": "set-cookie",
                        "snippet": _redact_cookie(raw_cookie),
                        "verified": True,
                    }
                ],
                confidence=0.9,
            )

    cors = headers.get("access-control-allow-origin", "")
    credentials = headers.get("access-control-allow-credentials", "").lower() == "true"
    if cors == "*" and credentials:
        add(
            title="CORS 通配放行且允许携带凭据",
            severity="high",
            category="cors",
            summary="响应同时返回 Access-Control-Allow-Origin: * 与 Allow-Credentials: true。",
            impact="任意站点都可能以用户身份读取跨域响应（取决于浏览器实现与具体接口）。",
            remediation="将 Allow-Origin 收敛为明确白名单，并复核 Allow-Credentials 的必要性。",
            evidence=[
                {
                    "kind": "http",
                    "url": url,
                    "header": "access-control-allow-origin",
                    "snippet": "Access-Control-Allow-Origin: *\nAccess-Control-Allow-Credentials: true",
                    "verified": True,
                }
            ],
        )

    if parts.scheme == "https":
        mixed = _MIXED_RE.findall(body)
        if mixed:
            unique = sorted(set(mixed))[:3]
            add(
                title="HTTPS 页面引用 HTTP 资源",
                severity="medium",
                category="mixed-content",
                summary="页面在 HTTPS 下加载了明文 HTTP 资源，混合内容会被浏览器拦截或降级。",
                impact="资源可能被链路上的攻击者替换，进而执行恶意脚本。",
                remediation="把资源地址改为 HTTPS 或站内相对路径，并对全站启用升级不安全请求策略。",
                evidence=[
                    {
                        "kind": "web",
                        "url": url,
                        "snippet": '<script src="{}">'.format(item) if item.endswith(".js") else item,
                        "verified": True,
                    }
                    for item in unique
                ],
            )

    if _PASSWORD_GET_RE.search(body):
        match = _PASSWORD_GET_RE.search(body)
        snippet = (match.group(0)[:400] if match else "").replace("\n", " ")
        add(
            title="口令表单使用 GET 提交",
            severity="medium",
            category="authentication",
            summary="包含密码输入框的表单以 GET 方式提交，凭据会出现在 URL、日志和 Referer 中。",
            impact="口令可能被写入访问日志、代理缓存或浏览器历史。",
            remediation="所有包含敏感字段的表单改用 POST，并通过 HTTPS 传输。",
            evidence=[{"kind": "web", "url": url, "snippet": snippet, "verified": True}],
            confidence=0.9,
        )

    if re.search(r"<title>\s*Index of /", body, re.IGNORECASE):
        add(
            title="目录列表可公开访问",
            severity="medium",
            category="misconfiguration",
            summary="响应内容显示为目录索引页，服务器会自动列出目录下的文件。",
            impact="攻击者可直接获取备份、配置或源码文件列表。",
            remediation="关闭目录自动索引，或在反向代理层拒绝目录请求。",
            evidence=[{"kind": "web", "url": url, "snippet": "<title>Index of /", "verified": True}],
        )

    tls = snapshot.get("tls") or {}
    if tls.get("checked") and not tls.get("error"):
        protocol = tls.get("protocol") or ""
        if protocol in ("TLSv1", "TLSv1.1"):
            add(
                title="TLS 协议版本过旧",
                severity="high",
                category="tls",
                summary="服务器协商使用 {}。".format(protocol),
                impact="旧协议存在已知密码学弱点，可能被降级或解密。",
                remediation="仅启用 TLS 1.2 与 TLS 1.3，并在负载均衡层关闭旧协议。",
                evidence=[{"kind": "tls", "url": url, "snippet": "negotiated protocol: {}".format(protocol), "verified": True}],
            )
        if tls.get("self_signed"):
            add(
                title="使用自签名证书",
                severity="medium",
                category="tls",
                summary="证书颁发者与主体一致，浏览器不会信任该证书。",
                impact="用户将被迫忽略证书告警，真实中间人攻击难以被发现。",
                remediation="改用公共 CA 或企业 CA 签发的证书，并配置自动续期。",
                evidence=[{"kind": "tls", "url": url, "snippet": "issuer = {}".format(tls.get("issuer", "")), "verified": True}],
                confidence=0.85,
            )

    return findings


def _split_header_values(value: str) -> List[str]:
    if not value:
        return []
    return [item.strip() for item in str(value).split("\n") if item.strip()]


def _redact_cookie(raw: str) -> str:
    text = raw.strip()
    if "=" in text:
        name, rest = text.split("=", 1)
        return "{}={}".format(name.strip(), "***")
    return text[:80]


def fetch_and_audit(url: str) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    snapshot = fetch_snapshot(url)
    return snapshot, audit_snapshot(snapshot)
