from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

from app.services.targets import resolve_target

WORDLISTS = {
    "small": "/opt/vulnhunter/wordlists/dirs-small.txt",
    "medium": "/opt/vulnhunter/wordlists/dirs-medium.txt",
    "params": "/opt/vulnhunter/wordlists/params.txt",
}

RISK_SAFE = "safe"
RISK_INTRUSIVE = "intrusive"
RISK_EXPLOIT = "exploit"


@dataclass
class ArgSpec:
    name: str
    type: str  # string | int | bool | enum | url | ports
    description: str
    required: bool = False
    default: Any = None
    choices: Optional[List[str]] = None

    def to_dict(self) -> Dict[str, Any]:
        data = {
            "name": self.name,
            "type": self.type,
            "description": self.description,
            "required": self.required,
        }
        if self.default is not None:
            data["default"] = self.default
        if self.choices:
            data["choices"] = self.choices
        return data


@dataclass
class ToolSpec:
    name: str
    display_name: str
    category: str
    description: str
    binary: str
    risk: str = RISK_SAFE
    args: List[ArgSpec] = field(default_factory=list)
    builder: Optional[Callable[[Dict[str, Any]], List[str]]] = None
    source_only: bool = False
    network_only: bool = True
    timeout: int = 240
    builtin: bool = False

    def to_dict(self, available: Optional[bool] = None) -> Dict[str, Any]:
        return {
            "name": self.name,
            "display_name": self.display_name,
            "category": self.category,
            "description": self.description,
            "binary": self.binary,
            "risk": self.risk,
            "args_schema": [arg.to_dict() for arg in self.args],
            "available": available,
        }


_PORTS_RE = re.compile(r"^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$")
_DOMAIN_RE = re.compile(r"^[A-Za-z0-9._-]{1,253}$")
_MODULE_RE = re.compile(r"^auxiliary/scanner/[a-z0-9_/]+$")


class ToolArgError(ValueError):
    pass


_WORDLIST_ALIASES = {
    "default": "small",
    "common": "small",
    "basic": "small",
    "normal": "small",
    "short": "small",
    "tiny": "small",
    "dir": "small",
    "dirs": "small",
    "large": "medium",
    "big": "medium",
    "full": "medium",
    "deep": "medium",
    "extended": "medium",
    "param": "params",
    "parameters": "params",
}

_SEVERITY_ORDER = ["low", "medium", "high", "critical"]
_NUCLEI_SEVERITY_SETS = [
    "low,medium,high,critical",
    "medium,high,critical",
    "high,critical",
]


def _normalize_wordlist(value: Any, arg: ArgSpec) -> str:
    """字典参数常被模型写成 default/large/完整路径，这里统一归一到可用选项。"""
    text = str(value).strip().lower()
    choices = [str(item) for item in (arg.choices or [])]
    for choice in choices:
        if text == choice.lower():
            return choice
    if "/" in text:
        # 兼容直接给出字典文件路径的情况，例如 .../dirs-medium.txt
        for key in ("medium", "params", "small"):
            if key in text and key in choices:
                return key
    alias = _WORDLIST_ALIASES.get(text)
    if alias and alias in choices:
        return alias
    default = str(arg.default or "")
    if default in choices:
        return default
    return choices[0] if choices else "small"


def _normalize_nuclei_severity(value: Any) -> str:
    """nuclei 的 severity 允许多级别组合，取覆盖所请求级别的最小预设。"""
    if isinstance(value, (list, tuple)):
        text = ",".join(str(item) for item in value)
    else:
        text = str(value)
    text = text.strip().lower().replace(";", ",").replace(" ", ",")
    levels = [item for item in text.split(",") if item in _SEVERITY_ORDER]
    if not levels:
        return _NUCLEI_SEVERITY_SETS[0]
    if "low" in levels:
        return _NUCLEI_SEVERITY_SETS[0]
    if "medium" in levels:
        return _NUCLEI_SEVERITY_SETS[1]
    return _NUCLEI_SEVERITY_SETS[2]


def _match_choice(value: Any, arg: ArgSpec) -> str:
    text = str(value).strip()
    for choice in arg.choices or []:
        if text.lower() == str(choice).lower():
            return str(choice)
    return text


def validate_args(spec: ToolSpec, raw: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        raise ToolArgError("工具参数必须是对象")
    known = {arg.name for arg in spec.args}
    unknown = [key for key in raw if key not in known]
    if unknown:
        raise ToolArgError("未知参数：{}".format(", ".join(sorted(unknown))))

    cleaned: Dict[str, Any] = {}
    for arg in spec.args:
        value = raw.get(arg.name, arg.default)
        if value in (None, "") and arg.required:
            raise ToolArgError("缺少参数 {}".format(arg.name))
        if value in (None, ""):
            continue
        if arg.type == "int":
            try:
                cleaned[arg.name] = int(value)
            except (TypeError, ValueError):
                raise ToolArgError("参数 {} 必须是整数".format(arg.name))
        elif arg.type == "bool":
            cleaned[arg.name] = bool(value)
        elif arg.type == "enum":
            if arg.name == "wordlist":
                value = _normalize_wordlist(value, arg)
            elif arg.name == "severity" and any("," in str(c) for c in (arg.choices or [])):
                value = _normalize_nuclei_severity(value)
            else:
                value = _match_choice(value, arg)
            if arg.choices and value not in arg.choices:
                raise ToolArgError("参数 {} 只能是 {}".format(arg.name, "/".join(arg.choices)))
            cleaned[arg.name] = value
        elif arg.type == "ports":
            text = str(value).strip()
            if not _PORTS_RE.match(text) or len(text) > 120:
                raise ToolArgError("端口格式应为 80,443 或 1-1000")
            cleaned[arg.name] = text
        elif arg.type == "url":
            cleaned[arg.name] = resolve_target(str(value)).url
        else:
            text = str(value).strip()
            if len(text) > 6000:
                raise ToolArgError("参数 {} 过长".format(arg.name))
            cleaned[arg.name] = text
    return cleaned


def build_argv(spec: ToolSpec, args: Dict[str, Any]) -> List[str]:
    if spec.builder is None:
        raise ToolArgError("工具 {} 不支持执行".format(spec.name))
    return spec.builder(args)


def _host(args: Dict[str, Any]) -> str:
    raw = str(args.get("target") or args.get("host") or "").strip()
    if not raw:
        raise ToolArgError("缺少目标")
    if "://" in raw:
        return resolve_target(raw).host
    if not _DOMAIN_RE.match(raw):
        raise ToolArgError("目标格式不合法")
    resolve_target("https://" + raw)
    return raw


def _wordlist(args: Dict[str, Any]) -> str:
    profile = args.get("wordlist", "small")
    path = WORDLISTS.get(str(profile))
    if not path:
        raise ToolArgError("未知字典配置")
    return path


def _sh_quote(value: str) -> str:
    return "'" + str(value).replace("'", "'\\''") + "'"


def _zap_script(binary: str, url: str, minutes: int, extra: str = "") -> str:
    """ZAP 脚本在容器内会校验 /zap/wrk 是否存在，且把报告路径强制拼到该目录。

    这里先建目录、把 JSON 报告写到 /zap/wrk/report.json，结束后再输出到标准输出。
    ZAP 退出码 0/1 表示“通过/有告警”，对本次扫描都算成功，2 才是错误。
    """
    return (
        "mkdir -p /zap/wrk && "
        "{binary} -t {url} -J report.json -m {minutes} -T 4 -I {extra}; rc=$?; "
        "echo '--- ZAP JSON ---'; cat /zap/wrk/report.json 2>/dev/null; "
        "[ $rc -le 1 ] && rc=0; exit $rc"
    ).format(
        binary=binary, url=_sh_quote(url), minutes=int(minutes), extra=extra
    )


def _gobuster_script(url: str, wordlist: str) -> str:
    """SPA 站点对任意路径都返回 200，gobuster 会因通配符检测直接退出。

    先探测一个随机路径，若返回 200 则按该响应长度设置 --exclude-length 区间，
    并加 --force 让预检查失败时继续，避免整次扫描“无法判定”。
    """
    base = "-u {u} -w {w} -q -t 10 --timeout 10s".format(u=_sh_quote(url), w=_sh_quote(wordlist))
    return (
        "t={u}; "
        "probe=\"$t/$(cat /proc/sys/kernel/random/uuid 2>/dev/null || date +%s)\"; "
        "code=$(curl -sk -o /dev/null -w '%{{http_code}}' --max-time 8 \"$probe\"); "
        "len=$(curl -sk -o /dev/null -w '%{{size_download}}' --max-time 8 \"$probe\"); "
        "if [ \"$code\" = \"200\" ] && [ \"$len\" -gt 0 ] 2>/dev/null; then "
        "low=$((len-300)); [ $low -lt 0 ] && low=0; "
        "exec gobuster dir {base} --exclude-length \"$low-$((len+500))\" --force; "
        "fi; "
        "exec gobuster dir {base}"
    ).format(u=_sh_quote(url), base=base)


TOOLS: List[ToolSpec] = [
    # ---------------------------------------------------------------- reconnaissance
    ToolSpec(
        name="dns_lookup",
        display_name="DNS 记录查询",
        category="recon",
        description="查询域名 A/MX/TXT/NS 记录，确认解析与邮件安全配置。",
        binary="dig",
        args=[
            ArgSpec("target", "string", "域名，例如 example.com", required=True),
            ArgSpec("record", "enum", "记录类型", default="A", choices=["A", "MX", "TXT", "NS", "CNAME"]),
        ],
        builder=lambda a: ["+short", a["target"], a.get("record", "A")],
        timeout=45,
    ),
    ToolSpec(
        name="whois_lookup",
        display_name="Whois 查询",
        category="recon",
        description="查询域名注册信息，用于确认资产归属。",
        binary="whois",
        args=[ArgSpec("target", "string", "域名", required=True)],
        builder=lambda a: [a["target"]],
        timeout=60,
    ),
    ToolSpec(
        name="subfinder",
        display_name="子域名枚举",
        category="recon",
        description="被动收集子域名，扩展授权范围内的攻击面。",
        binary="subfinder",
        args=[ArgSpec("domain", "string", "根域名", required=True)],
        builder=lambda a: ["-d", a["domain"], "-silent", "-timeout", "30"],
        timeout=120,
    ),
    ToolSpec(
        name="amass",
        display_name="Amass 深度子域枚举",
        category="recon",
        description="被动聚合多来源子域名，覆盖 subfinder 遗漏的资产。",
        binary="amass",
        args=[
            ArgSpec("domain", "string", "根域名", required=True),
            ArgSpec("minutes", "int", "最长枚举分钟数", default=3),
        ],
        builder=lambda a: [
            "enum",
            "-passive",
            "-d",
            a["domain"],
            "-timeout",
            str(a.get("minutes", 3)),
        ],
        timeout=300,
    ),
    ToolSpec(
        name="naabu",
        display_name="Naabu 快速端口扫描",
        category="recon",
        description="高速扫描开放端口，适合先全量发现再由 nmap 精扫。",
        binary="naabu",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("target", "string", "主机名或 IP", required=True),
            ArgSpec("ports", "ports", "端口范围，留空使用前 1000 个常见端口", default=""),
        ],
        builder=lambda a: _naabu(a),
        timeout=240,
    ),
    ToolSpec(
        name="nmap_service",
        display_name="端口与服务识别",
        category="recon",
        description="识别开放端口和运行的服务版本。",
        binary="nmap",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("target", "string", "主机名或 IP", required=True),
            ArgSpec("ports", "ports", "端口范围，留空扫描常见端口", default=""),
        ],
        builder=lambda a: _nmap_service(a),
        timeout=240,
    ),
    ToolSpec(
        name="nmap_vuln",
        display_name="Nmap 漏洞脚本扫描",
        category="recon",
        description="使用 nmap NSE vuln 脚本探测已知服务漏洞。",
        binary="nmap",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("target", "string", "主机名或 IP", required=True),
            ArgSpec("ports", "ports", "端口范围", default=""),
        ],
        builder=lambda a: _nmap_vuln(a),
        timeout=300,
    ),
    # ---------------------------------------------------------------- web
    ToolSpec(
        name="httpx_probe",
        display_name="HTTP 指纹识别",
        category="web",
        description="获取状态码、标题和技术栈指纹。",
        binary="httpx",
        args=[ArgSpec("url", "url", "目标网址", required=True)],
        builder=lambda a: [
            "-u",
            a["url"],
            "-silent",
            "-status-code",
            "-title",
            "-tech-detect",
            "-follow-redirects",
            "-no-color",
        ],
        timeout=90,
    ),
    ToolSpec(
        name="whatweb",
        display_name="Web 技术识别",
        category="web",
        description="识别 CMS、框架、服务器组件及版本。",
        binary="whatweb",
        args=[ArgSpec("url", "url", "目标网址", required=True)],
        builder=lambda a: ["--no-errors", "-a", "1", a["url"]],
        timeout=120,
    ),
    ToolSpec(
        name="wafw00f",
        display_name="WAF 识别",
        category="web",
        description="判断目标是否部署 WAF，便于选择测试策略。",
        binary="wafw00f",
        args=[ArgSpec("url", "url", "目标网址", required=True)],
        builder=lambda a: ["-a", a["url"]],
        timeout=90,
    ),
    ToolSpec(
        name="nikto",
        display_name="Nikto Web 扫描",
        category="web",
        description="检查危险文件、过期组件和常见配置问题。",
        binary="nikto",
        risk=RISK_INTRUSIVE,
        args=[ArgSpec("url", "url", "目标网址", required=True)],
        builder=lambda a: ["-h", a["url"], "-nointeractive", "-maxtime", "150s", "-Tuning", "123b"],
        timeout=210,
    ),
    ToolSpec(
        name="nuclei",
        display_name="Nuclei 模板扫描",
        category="web",
        description="基于社区模板检测已知漏洞与错误配置。",
        binary="nuclei",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("url", "url", "目标网址", required=True),
            ArgSpec(
                "severity",
                "enum",
                "严重级别过滤",
                default="medium,high,critical",
                choices=["low,medium,high,critical", "medium,high,critical", "high,critical"],
            ),
        ],
        # 单 URL 场景下跑全量模板会超过工具超时（实测 14k 模板 300s 未完成），
        # 这里限定到与「已知漏洞 / 错误配置 / 暴露面」相关的目录，并限制速率。
        builder=lambda a: [
            "-u",
            a["url"],
            "-t",
            "/opt/vulnhunter/nuclei-templates/http/exposures",
            "-t",
            "/opt/vulnhunter/nuclei-templates/http/misconfiguration",
            "-t",
            "/opt/vulnhunter/nuclei-templates/http/cves",
            "-t",
            "/opt/vulnhunter/nuclei-templates/http/default-logins",
            "-t",
            "/opt/vulnhunter/nuclei-templates/http/takeovers",
            "-severity",
            a.get("severity", "medium,high,critical"),
            "-etags",
            "dos,fuzz,intrusive,brute-force,bruteforce",
            "-rate-limit",
            "300",
            "-concurrency",
            "25",
            "-bulk-size",
            "25",
            "-silent",
            "-no-color",
            "-no-interactsh",
            "-duc",
            "-timeout",
            "5",
            "-retries",
            "0",
        ],
        timeout=420,
    ),
    ToolSpec(
        name="zap_baseline",
        display_name="ZAP 基线扫描",
        category="web",
        description="OWASP ZAP 被动基线扫描，检查响应头、Cookie、暴露文件等配置问题。",
        binary="sh",
        args=[
            ArgSpec("url", "url", "目标网址", required=True),
            ArgSpec("minutes", "int", "最长扫描分钟数", default=2),
        ],
        builder=lambda a: [
            "-c",
            _zap_script("zap-baseline.py", a["url"], a.get("minutes", 2)),
        ],
        timeout=600,
    ),
    ToolSpec(
        name="zap_full_scan",
        display_name="ZAP 主动扫描",
        category="web",
        description="OWASP ZAP 主动扫描，发送攻击载荷检测注入、XSS、路径穿越等漏洞。",
        binary="sh",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("url", "url", "目标网址", required=True),
            ArgSpec("minutes", "int", "最长扫描分钟数", default=3),
        ],
        builder=lambda a: [
            "-c",
            _zap_script("zap-full-scan.py", a["url"], a.get("minutes", 3), extra="-j"),
        ],
        timeout=900,
    ),
    ToolSpec(
        name="wapiti",
        display_name="Wapiti DAST 扫描",
        category="web",
        description="主动爬取并检测注入、XSS、文件包含、SSRF 等 Web 漏洞。",
        binary="wapiti",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("url", "url", "目标网址", required=True),
            ArgSpec("depth", "int", "爬取深度", default=2),
        ],
        builder=lambda a: [
            "-u",
            a["url"],
            "-f",
            "json",
            "-o",
            "/dev/stdout",
            "--flush-session",
            "-d",
            str(a.get("depth", 2)),
            "-t",
            "10",
        ],
        timeout=360,
    ),
    ToolSpec(
        name="gobuster_dir",
        display_name="目录爆破",
        category="web",
        description="枚举隐藏目录与备份文件。",
        binary="sh",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("url", "url", "目标网址", required=True),
            ArgSpec("wordlist", "enum", "字典规模", default="small", choices=["small", "medium"]),
        ],
        builder=lambda a: ["-c", _gobuster_script(a["url"], _wordlist(a))],
        timeout=240,
    ),
    ToolSpec(
        name="ffuf_fuzz",
        display_name="FFUF 路径模糊测试",
        category="web",
        description="使用 FUZZ 占位符进行路径或参数模糊测试。",
        binary="ffuf",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("url", "string", "含 FUZZ 的网址，例如 https://a.com/FUZZ", required=True),
            ArgSpec("wordlist", "enum", "字典规模", default="small", choices=["small", "medium", "params"]),
        ],
        builder=lambda a: [
            "-u",
            _ensure_fuzz_url(a["url"]),
            "-w",
            _wordlist(a),
            "-mc",
            "200,204,301,302,307,401,403,500",
            "-t",
            "10",
            "-s",
            "-timeout",
            "10",
        ],
        timeout=240,
    ),
    ToolSpec(
        name="curl_headers",
        display_name="响应头抓取",
        category="web",
        description="只读取一次响应头与状态行，作为证据快照。",
        binary="curl",
        args=[ArgSpec("url", "url", "目标网址", required=True)],
        builder=lambda a: [
            "-sS",
            "-D",
            "-",
            "-o",
            "/dev/null",
            "--max-time",
            "20",
            "-A",
            "VulnHunter-AI/0.1 (authorised-assessment)",
            a["url"],
        ],
        timeout=40,
    ),
    ToolSpec(
        name="katana",
        display_name="Katana 爬虫",
        category="web",
        description="爬取页面、表单与 JS 中的链接和接口，为 nuclei/ffuf 提供入口。",
        binary="katana",
        args=[
            ArgSpec("url", "url", "目标网址", required=True),
            ArgSpec("depth", "int", "爬取深度", default=2),
        ],
        builder=lambda a: [
            "-u",
            a["url"],
            "-d",
            str(a.get("depth", 2)),
            "-jc",
            "-silent",
            "-no-color",
            "-timeout",
            "10",
            "-rl",
            "50",
        ],
        timeout=240,
    ),
    ToolSpec(
        name="arjun_params",
        display_name="Arjun 参数发现",
        category="web",
        description="发现 URL 与表单中未公开的参数，扩展注入测试面。",
        binary="arjun",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("url", "url", "目标网址", required=True),
            ArgSpec(
                "method",
                "enum",
                "请求方法",
                default="GET,POST",
                choices=["GET", "POST", "GET,POST"],
            ),
        ],
        builder=lambda a: [
            "-u",
            a["url"],
            "-m",
            a.get("method", "GET,POST"),
            "-t",
            "10",
            "--disable-redirects",
        ],
        timeout=240,
    ),
    ToolSpec(
        name="tls_scan",
        display_name="TLS 配置检测",
        category="web",
        description="检测协议版本、弱套件与证书配置（testssl.sh）。",
        binary="testssl.sh",
        args=[ArgSpec("target", "string", "主机名或 URL", required=True)],
        builder=lambda a: [
            "--quiet",
            "--color",
            "0",
            "--fast",
            "--severity",
            "MEDIUM",
            "--warnings",
            "batch",
            _host_port(a),
        ],
        timeout=240,
    ),
    ToolSpec(
        name="ssh_audit",
        display_name="SSH 配置审计",
        category="web",
        description="审计 SSH 服务支持的算法与已知弱点。",
        binary="ssh-audit",
        args=[ArgSpec("target", "string", "主机名", required=True)],
        builder=lambda a: [_host(a)],
        timeout=90,
    ),
    ToolSpec(
        name="wpscan",
        display_name="WordPress 扫描",
        category="web",
        description="枚举 WordPress 版本、插件与已知漏洞。",
        binary="wpscan",
        risk=RISK_INTRUSIVE,
        args=[ArgSpec("url", "url", "站点根地址", required=True)],
        builder=lambda a: [
            "--url",
            a["url"],
            "--no-banner",
            "--no-update",
            "--stealthy",
            "--disable-tls-checks",
            "--max-scan-duration",
            "180",
        ],
        timeout=240,
    ),
    ToolSpec(
        name="enum4linux",
        display_name="SMB 枚举",
        category="recon",
        description="枚举 SMB 共享、用户与策略信息。",
        binary="enum4linux",
        risk=RISK_INTRUSIVE,
        args=[ArgSpec("target", "string", "主机名或 IP", required=True)],
        builder=lambda a: ["-a", _host(a)],
        timeout=240,
    ),
    ToolSpec(
        name="snmpwalk",
        display_name="SNMP 枚举",
        category="recon",
        description="读取 SNMP 公共信息，确认弱团体字。",
        binary="snmpwalk",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("target", "string", "主机名或 IP", required=True),
            ArgSpec("community", "enum", "团体字", default="public", choices=["public", "private"]),
        ],
        builder=lambda a: ["-v2c", "-c", a.get("community", "public"), "-t", "3", "-r", "1", _host(a)],
        timeout=90,
    ),
    # ---------------------------------------------------------------- vulnerability / exploitation
    ToolSpec(
        name="sqlmap_scan",
        display_name="SQL 注入检测",
        category="exploit",
        description="对单个参数做低风险 SQL 注入探测，不导出数据。",
        binary="sqlmap",
        risk=RISK_INTRUSIVE,
        args=[ArgSpec("url", "url", "带参数的网址", required=True)],
        builder=lambda a: [
            "-u",
            a["url"],
            "--batch",
            "--smart",
            "--level=1",
            "--risk=1",
            "--timeout=15",
            "--retries=0",
            "--flush-session",
            "--output-dir=/tmp/sqlmap",
            "--disable-coloring",
        ],
        timeout=300,
    ),
    ToolSpec(
        name="dalfox_xss",
        display_name="XSS 检测",
        category="exploit",
        description="探测反射型 XSS 与不安全的 DOM 处理。",
        binary="dalfox",
        risk=RISK_INTRUSIVE,
        args=[ArgSpec("url", "url", "目标网址", required=True)],
        builder=lambda a: ["url", a["url"], "--silence", "--no-color", "--timeout", "20", "--skip-bav"],
        timeout=240,
    ),
    ToolSpec(
        name="commix_scan",
        display_name="命令注入检测",
        category="exploit",
        description="探测命令注入点，不执行破坏性命令。",
        binary="commix",
        risk=RISK_INTRUSIVE,
        args=[ArgSpec("url", "url", "带参数的网址", required=True)],
        builder=lambda a: ["--url", a["url"], "--batch", "--level=1", "--timeout=15"],
        timeout=240,
    ),
    ToolSpec(
        name="searchsploit",
        display_name="Exploit-DB 检索",
        category="exploit",
        description="离线检索与组件版本匹配的公开利用代码。",
        binary="searchsploit",
        args=[ArgSpec("query", "string", "组件与版本", required=True)],
        builder=lambda a: ["--id", a["query"]],
        timeout=60,
    ),
    ToolSpec(
        name="msf_search",
        display_name="Metasploit 模块检索",
        category="exploit",
        description="检索可用的 Metasploit 模块。",
        binary="msfconsole",
        args=[ArgSpec("query", "string", "检索关键词", required=True)],
        builder=lambda a: ["-q", "-n", "-x", "search {}; exit".format(a["query"])],
        timeout=150,
    ),
    ToolSpec(
        name="msf_aux_scan",
        display_name="Metasploit 辅助扫描",
        category="exploit",
        description="运行 auxiliary/scanner 模块验证漏洞，不执行提权或持久化。",
        binary="msfconsole",
        risk=RISK_INTRUSIVE,
        args=[
            ArgSpec("module", "string", "auxiliary/scanner/... 模块名", required=True),
            ArgSpec("target", "string", "主机名或 IP", required=True),
            ArgSpec("port", "int", "端口", default=0),
        ],
        builder=lambda a: _msf_aux(a),
        timeout=300,
    ),
    ToolSpec(
        name="hydra_brute",
        display_name="凭据强度测试",
        category="exploit",
        description="对授权目标做小规模口令强度验证（默认 100 条字典）。",
        binary="hydra",
        risk=RISK_EXPLOIT,
        args=[
            ArgSpec("target", "string", "主机名或 IP", required=True),
            ArgSpec("service", "enum", "服务", default="ssh", choices=["ssh", "ftp", "rdp"]),
            ArgSpec("username", "string", "测试账号", required=True),
        ],
        builder=lambda a: [
            "-l",
            a["username"],
            "-P",
            "/opt/vulnhunter/wordlists/passwords-top100.txt",
            "-t",
            "2",
            "-f",
            "-V",
            _host(a),
            a.get("service", "ssh"),
        ],
        timeout=300,
    ),
    # ---------------------------------------------------------------- source
    ToolSpec(
        name="semgrep",
        display_name="Semgrep 静态分析",
        category="source",
        description="按规则集扫描源码中的注入、XSS、反序列化等问题。",
        binary="semgrep",
        source_only=True,
        network_only=False,
        args=[ArgSpec("path", "string", "相对路径，默认 .", default=".")],
        builder=lambda a: [
            "scan",
            "--config=auto",
            "--json",
            "--quiet",
            "--timeout",
            "120",
            "--max-target-bytes",
            "2000000",
            a.get("path", "."),
        ],
        timeout=300,
    ),
    ToolSpec(
        name="bandit",
        display_name="Bandit Python 审计",
        category="source",
        description="面向 Python 代码的安全缺陷扫描。",
        binary="bandit",
        source_only=True,
        network_only=False,
        args=[ArgSpec("path", "string", "相对路径，默认 .", default=".")],
        builder=lambda a: ["-r", a.get("path", "."), "-f", "json", "-q"],
        timeout=240,
    ),
    ToolSpec(
        name="trivy_fs",
        display_name="Trivy 依赖与密钥扫描",
        category="source",
        description="检查依赖漏洞、IaC 错误配置和硬编码凭据。",
        binary="trivy",
        source_only=True,
        network_only=False,
        args=[ArgSpec("path", "string", "相对路径，默认 .", default=".")],
        builder=lambda a: [
            "fs",
            "--format",
            "json",
            "--quiet",
            "--scanners",
            "vuln,secret,misconfig",
            a.get("path", "."),
        ],
        timeout=300,
    ),
    ToolSpec(
        name="osv_scanner",
        display_name="OSV 依赖漏洞扫描",
        category="source",
        description="基于 OSV 数据库检查锁定文件中的依赖漏洞，补充 Trivy 的生态覆盖。",
        binary="osv-scanner",
        source_only=True,
        network_only=False,
        args=[ArgSpec("path", "string", "相对路径，默认 .", default=".")],
        builder=lambda a: [
            "scan",
            "source",
            "-r",
            a.get("path", "."),
            "--format",
            "json",
        ],
        timeout=300,
    ),
    ToolSpec(
        name="gitleaks_scan",
        display_name="Gitleaks 密钥扫描",
        category="source",
        description="发现仓库中的 API Key、Token 与私钥。",
        binary="gitleaks",
        source_only=True,
        network_only=False,
        args=[ArgSpec("path", "string", "相对路径，默认 .", default=".")],
        builder=lambda a: ["detect", "--no-git", "--source", a.get("path", "."), "-v"],
        timeout=180,
    ),
    ToolSpec(
        name="trufflehog_scan",
        display_name="TruffleHog 密钥扫描",
        category="source",
        description="扫描并尝试验证代码中的云密钥、Token 与私钥，识别真实有效凭据。",
        binary="trufflehog",
        source_only=True,
        network_only=False,
        args=[ArgSpec("path", "string", "相对路径，默认 .", default=".")],
        builder=lambda a: [
            "filesystem",
            a.get("path", "."),
            "--json",
            "--no-update",
        ],
        timeout=300,
    ),
    # ---------------------------------------------------------------- builtin
    ToolSpec(
        name="passive_web_audit",
        display_name="被动 Web 审计",
        category="builtin",
        description="抓取页面并检查响应头、Cookie、混合内容与证书，生成可核验证据。",
        binary="",
        builtin=True,
        network_only=True,
        args=[ArgSpec("url", "url", "目标网址，默认使用扫描目标", required=False)],
    ),
    ToolSpec(
        name="source_grep",
        display_name="源码检索",
        category="builtin",
        description="在已索引源码中按正则检索，返回真实文件与行号。",
        binary="",
        builtin=True,
        source_only=True,
        network_only=False,
        args=[
            ArgSpec("pattern", "string", "正则表达式", required=True),
            ArgSpec("glob", "string", "文件名过滤，例如 *.py", default=""),
            ArgSpec("limit", "int", "最多返回条数", default=20),
        ],
    ),
    ToolSpec(
        name="read_source_file",
        display_name="读取源码文件",
        category="builtin",
        description="读取已上传源码中的文件片段，用于确认证据。",
        binary="",
        builtin=True,
        source_only=True,
        network_only=False,
        args=[
            ArgSpec("path", "string", "文件相对路径", required=True),
            ArgSpec("start", "int", "起始行", default=1),
            ArgSpec("end", "int", "结束行", default=200),
        ],
    ),
    ToolSpec(
        name="list_source_files",
        display_name="列出源码文件",
        category="builtin",
        description="列出已索引的文件，可按路径前缀过滤。",
        binary="",
        builtin=True,
        source_only=True,
        network_only=False,
        args=[
            ArgSpec("prefix", "string", "路径前缀", default=""),
            ArgSpec("limit", "int", "最多返回条数", default=100),
        ],
    ),
    ToolSpec(
        name="record_finding",
        display_name="登记问题",
        category="builtin",
        description="把确认的问题连同证据写入报告，证据会在结束时回查。",
        binary="",
        builtin=True,
        network_only=False,
        args=[
            ArgSpec("title", "string", "问题标题", required=True),
            ArgSpec("severity", "enum", "风险等级", required=True, choices=["critical", "high", "medium", "low", "info"]),
            ArgSpec("category", "string", "分类，例如 sql-injection", default=""),
            ArgSpec("summary", "string", "观察事实", required=True),
            ArgSpec("impact", "string", "潜在影响", default=""),
            ArgSpec("remediation", "string", "修复建议", default=""),
            ArgSpec("location", "string", "位置描述", default=""),
            ArgSpec("evidence", "string", "证据 JSON 数组字符串", default="[]"),
        ],
    ),
    ToolSpec(
        name="finish_scan",
        display_name="结束审查",
        category="builtin",
        description="结束本次审查并提交总结。",
        binary="",
        builtin=True,
        network_only=False,
        args=[ArgSpec("summary", "string", "本次审查总结", required=True)],
    ),
]

TOOL_MAP: Dict[str, ToolSpec] = {tool.name: tool for tool in TOOLS}


def get_tool(name: str) -> Optional[ToolSpec]:
    return TOOL_MAP.get(name)


def tools_for_mode(mode: str, exploitation: bool) -> List[ToolSpec]:
    result = []
    for tool in TOOLS:
        if mode == "web" and tool.source_only:
            continue
        if mode == "source" and tool.network_only:
            continue
        if tool.risk == RISK_EXPLOIT and not exploitation:
            continue
        result.append(tool)
    return result


# ---------------------------------------------------------------------- builders
def _nmap_service(args: Dict[str, Any]) -> List[str]:
    cmd = ["-sV", "-Pn", "-T4", "--host-timeout", "200s", "-oN", "-"]
    ports = args.get("ports") or ""
    cmd += (["-p", ports] if ports else ["--top-ports", "200"])
    cmd.append(_host(args))
    return cmd


def _nmap_vuln(args: Dict[str, Any]) -> List[str]:
    cmd = ["-Pn", "-T4", "--script", "vuln", "--host-timeout", "260s", "-oN", "-"]
    ports = args.get("ports") or ""
    cmd += (["-p", ports] if ports else ["--top-ports", "100"])
    cmd.append(_host(args))
    return cmd


def _naabu(args: Dict[str, Any]) -> List[str]:
    cmd = ["-host", _host(args), "-silent", "-no-color", "-rate", "1000", "-timeout", "1000",
           "-scan-type", "c"]
    ports = args.get("ports") or ""
    cmd += (["-p", ports] if ports else ["-top-ports", "1000"])
    return cmd


def _ensure_fuzz_url(raw: str) -> str:
    text = str(raw).strip()
    if "FUZZ" not in text:
        raise ToolArgError("ffuf 的网址必须包含 FUZZ 占位符")
    base = text.replace("FUZZ", "vulnhunter-probe")
    checked = resolve_target(base).url
    return checked.replace("vulnhunter-probe", "FUZZ")


def _host_port(args: Dict[str, Any]) -> str:
    raw = str(args.get("target") or "").strip()
    host = _host(args)
    if "://" in raw:
        target = resolve_target(raw)
        return "{}:{}".format(target.host, target.port)
    return "{}:443".format(host)


def _msf_aux(args: Dict[str, Any]) -> List[str]:
    module = str(args.get("module") or "").strip()
    if not _MODULE_RE.match(module):
        raise ToolArgError("只允许 auxiliary/scanner/ 下的扫描模块")
    commands = ["use {}".format(module), "set RHOSTS {}".format(_host(args))]
    if args.get("port"):
        commands.append("set RPORT {}".format(int(args["port"])))
    commands += ["set THREADS 4", "run", "exit"]
    return ["-q", "-n", "-x", "; ".join(commands)]
