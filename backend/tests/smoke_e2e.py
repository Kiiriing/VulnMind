"""End-to-end smoke test: web scan, source scan, association, patch, verification.

Runs entirely offline:
- a small vulnerable HTTP site is served on localhost,
- a stub OpenAI-compatible model drives the agent,
- the FastAPI app runs with a temporary data directory.

Execute from backend/:  .venv\\Scripts\\python.exe tests\\smoke_e2e.py
"""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import threading
import time
import zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DATA_DIR = tempfile.mkdtemp(prefix="vh-e2e-")
os.environ["VULNHUNTER_DATA_DIR"] = DATA_DIR
os.environ["VULNHUNTER_ALLOW_PRIVATE_TARGETS"] = "1"
os.environ["VULNHUNTER_INLINE_WORKER"] = "1"
os.environ["VULNHUNTER_WORKER_POLL"] = "0.2"
os.environ["VULNHUNTER_SECRET_KEY"] = "e2e-test-secret"
os.environ["VULNHUNTER_DATABASE_URL"] = "sqlite:///" + str(Path(DATA_DIR) / "e2e.db")

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402

SITE_DIR = Path(DATA_DIR) / "site"
SITE_DIR.mkdir(parents=True, exist_ok=True)
(SITE_DIR / "index.html").write_text(
    """<!doctype html>
<html>
<head><title>Demo Shop</title></head>
<body>
<h1>Demo Shop</h1>
<form method="get" action="/login">
  <input name="user">
  <input type="password" name="password">
  <button>登录</button>
</form>
<script src="http://cdn.example.com/app.js"></script>
</body>
</html>
""",
    encoding="utf-8",
)


class SiteHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE_DIR), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Set-Cookie", "session=abc123; Path=/")
        super().end_headers()

    def log_message(self, *args) -> None:  # silence
        pass


class StubModelHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args) -> None:
        pass

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("content-length", 0))
        payload = json.loads(self.rfile.read(length) or b"{}")
        messages = payload.get("messages", [])
        content = decide(messages)
        body = json.dumps(
            {
                "id": "stub",
                "object": "chat.completion",
                "model": "stub-agent",
                "choices": [
                    {"index": 0, "message": {"role": "assistant", "content": json.dumps(content, ensure_ascii=False)}, "finish_reason": "stop"}
                ],
                "usage": {"prompt_tokens": 120, "completion_tokens": 60, "total_tokens": 180},
            }
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def decide(messages: list) -> dict:
    system = messages[0]["content"] if messages else ""
    if "代码修复工程师" in system:
        return {
            "summary": "限制可执行命令，避免任意命令注入",
            "reason": "只允许白名单命令，其余请求直接拒绝，避免把用户输入拼进 shell。",
            "edits": [
                {
                    "path": "app.py",
                    "search": "    os.system(cmd)\n",
                    "replace": '    allowed = {"date", "uptime"}\n    if cmd not in allowed:\n        return "blocked", 400\n    os.system(cmd)\n',
                }
            ],
        }

    if len(messages) < 2:
        return {"action": "finish", "summary": "没有上下文"}
    first_user = messages[1]["content"]
    turns = sum(1 for item in messages if item.get("role") == "assistant")

    if "源码静态审查" in first_user:
        if turns == 0:
            return {"action": "run_tool", "tool": "source_grep", "args": {"pattern": "os\\.system"}}
        if turns == 1:
            return {
                "action": "run_tool",
                "tool": "record_finding",
                "args": {
                    "title": "命令注入：直接把请求参数传给 os.system",
                    "severity": "critical",
                    "category": "command-injection",
                    "summary": "run 处理函数把 cmd 查询参数直接传给 os.system，攻击者可执行任意命令。",
                    "impact": "攻击者可读取、修改服务器文件，或横向移动。",
                    "remediation": "使用白名单或参数化调用，不要拼接 shell。",
                    "location": "app.py",
                    "evidence": json.dumps(
                        [
                            {
                                "kind": "source",
                                "path": "app.py",
                                "snippet": "    os.system(cmd)\n",
                            }
                        ]
                    ),
                },
            }
        return {"action": "finish", "summary": "已在 app.py 确认命令注入，并给出修复建议。"}

    match = re.search(r"目标：(http\S+)", first_user)
    target = match.group(1) if match else ""
    if turns == 0:
        return {"action": "run_tool", "tool": "passive_web_audit", "args": {"url": target}}
    return {"action": "finish", "summary": "确定性检查覆盖了响应头、Cookie、混合内容与表单提交方式。"}


def wait_terminal(client: TestClient, scan_id: str, headers: dict, timeout: float = 90) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        response = client.get(f"/api/scans/{scan_id}", headers=headers)
        if response.status_code != 200:
            raise AssertionError("scan detail failed: {} {}".format(response.status_code, response.text[:500]))
        detail = response.json()
        if detail["status"] in ("completed", "failed", "cancelled"):
            return detail
        time.sleep(0.4)
    raise AssertionError("scan did not finish in time: {}".format(scan_id))


def main() -> None:
    site = ThreadingHTTPServer(("127.0.0.1", 8123), SiteHandler)
    stub = ThreadingHTTPServer(("127.0.0.1", 8124), StubModelHandler)
    threading.Thread(target=site.serve_forever, daemon=True).start()
    threading.Thread(target=stub.serve_forever, daemon=True).start()

    failures: list[str] = []

    def check(name: str, condition: bool, detail: str = "") -> None:
        print(("PASS  " if condition else "FAIL  ") + name + ((" · " + detail) if detail else ""))
        if not condition:
            failures.append(name)

    try:
        with TestClient(app) as client:
            login = client.post(
                "/api/auth/login",
                json={"email": "admin@vulnhunter.local", "password": "admin12345"},
            )
            check("管理员登录", login.status_code == 200)
            token = login.json()["token"]
            headers = {"Authorization": "Bearer " + token}

            saved = client.put(
                "/api/settings/provider",
                headers=headers,
                json={
                    "provider": "openai",
                    "base_url": "http://127.0.0.1:8124/v1",
                    "model": "stub-agent",
                    "api_key": "stub-key",
                    "temperature": 0.1,
                    "max_tokens": 2048,
                    "timeout_seconds": 30,
                    "enable_exploitation": True,
                },
            )
            check("保存模型配置", saved.status_code == 200 and saved.json()["api_key_set"])
            tested = client.post("/api/settings/provider/test", headers=headers)
            check("模型连接测试", tested.status_code == 200, tested.text[:120])

            created = client.post(
                "/api/scans",
                headers={**headers, "Idempotency-Key": "e2e-web-1"},
                json={
                    "mode": "web",
                    "target_url": "http://127.0.0.1:8123/",
                    "objective": "检查响应头、Cookie 与表单安全问题",
                    "authorization_confirmed": True,
                    "authorization_note": "本地演示站点",
                },
            )
            check("创建网页审查", created.status_code == 200, created.text[:200])
            scan_id = created.json()["id"]

            web_scan = wait_terminal(client, scan_id, headers)
            check("网页审查完成", web_scan["status"] == "completed", web_scan.get("error", ""))
            check("报告已生成", bool(web_scan.get("report_md")))
            web_findings = client.get(f"/api/findings?scan_id={scan_id}", headers=headers).json()
            check("网页审查发现问题", len(web_findings) >= 3, "{} 条".format(len(web_findings)))
            tool_names = [step["tool"] for step in web_scan["steps"]]
            check("记录了工具执行", "passive_web_audit" in tool_names, str(tool_names))
            check(
                "证据已回查",
                all(item["verified"] for item in web_findings if item["severity"] != "info"),
                str([(item["title"], item["verified"]) for item in web_findings]),
            )

            source_dir = Path(DATA_DIR) / "src"
            source_dir.mkdir(exist_ok=True)
            (source_dir / "app.py").write_text(
                "import os\n"
                "from flask import Flask, request\n\n"
                "app = Flask(__name__)\n\n"
                "@app.route(\"/run\")\n"
                "def run():\n"
                "    cmd = request.args.get(\"cmd\", \"\")\n"
                "    os.system(cmd)\n"
                "    return \"ok\"\n",
                encoding="utf-8",
            )
            archive = Path(DATA_DIR) / "demo-source.zip"
            with zipfile.ZipFile(archive, "w") as zf:
                zf.write(source_dir / "app.py", "app.py")

            with open(archive, "rb") as handle:
                uploaded = client.post(
                    "/api/sources",
                    headers=headers,
                    files={"file": ("demo-source.zip", handle, "application/zip")},
                )
            check("上传源码 ZIP", uploaded.status_code == 200, uploaded.text[:200])
            version = uploaded.json()
            check("索引到 app.py", version["file_count"] >= 1, str(version.get("languages")))

            source_scan = client.post(
                "/api/scans",
                headers={**headers, "Idempotency-Key": "e2e-source-1"},
                json={
                    "mode": "source",
                    "source_version_id": version["id"],
                    "objective": "检查命令执行与硬编码密钥",
                    "authorization_confirmed": True,
                },
            )
            check("创建源码审查", source_scan.status_code == 200, source_scan.text[:200])
            source_id = source_scan.json()["id"]
            source_result = wait_terminal(client, source_id, headers)
            check("源码审查完成", source_result["status"] == "completed", source_result.get("error", ""))

            findings = client.get(f"/api/findings?scan_id={source_id}", headers=headers).json()
            check("登记了命令注入问题", len(findings) == 1, str([item["title"] for item in findings]))
            finding_id = findings[0]["id"]
            detail = client.get(f"/api/findings/{finding_id}", headers=headers).json()
            check("源码证据已核验并定位行号", detail["verified"] and detail["evidence"][0]["line_start"] == 9,
                  str(detail["evidence"][0]))
            check("问题被标记为已核验", detail["verified"])

            associated = client.post(
                f"/api/findings/{finding_id}/associate",
                headers=headers,
                json={"source_version_id": version["id"]},
            )
            check("关联源码", associated.status_code == 200, associated.text[:200])
            check("关联路径正确", associated.json()[0]["path"] == "app.py", associated.text[:200])

            patched = client.post(
                f"/api/findings/{finding_id}/patches",
                headers=headers,
                json={},
            )
            check("生成候选补丁", patched.status_code == 200, patched.text[:300])
            patch = patched.json()
            check("补丁可独立应用", patch["apply_check"] == "passed", patch.get("apply_check_log", ""))
            check(
                "差异包含修复改动",
                "allowed" in patch["diff_text"] and "@@ " in patch["diff_text"],
                patch["diff_text"][:200],
            )

            patch_file = client.get(f"/api/patches/{patch['id']}/download?kind=patch", headers=headers)
            check("下载 .patch", patch_file.status_code == 200 and len(patch_file.content) > 50)
            package = client.get(f"/api/patches/{patch['id']}/download?kind=package", headers=headers)
            check("下载修复包", package.status_code == 200 and len(package.content) > 200)
            fixed_zip = Path(DATA_DIR) / "fixed.zip"
            fixed_zip.write_bytes(package.content)
            with zipfile.ZipFile(str(fixed_zip)) as zf:
                fixed_source = zf.read("app.py").decode("utf-8")
            check("修复包内源码已更新", "allowed = {" in fixed_source and len(fixed_source) > 100)

            stream = client.get(f"/api/scans/{scan_id}/stream?after=0", headers=headers, timeout=30)
            check("SSE 事件可续读", stream.status_code == 200 and "data:" in stream.text, stream.text[:120])

            accepted = client.post(f"/api/patches/{patch['id']}/accept", headers=headers, json={"note": "演示接受"})
            check("接受补丁版本", accepted.status_code == 200 and accepted.json()["status"] == "accepted")
            finding_after = client.get(f"/api/findings/{finding_id}", headers=headers).json()
            check("问题状态变为已接受", finding_after["status"] == "accepted", finding_after["status"])

            verification = client.post(
                f"/api/patches/{patch['id']}/verifications",
                headers=headers,
                json={
                    "test_name": "命令注入回归",
                    "base_result": "fail",
                    "patched_result": "pass",
                    "environment": "本地 pytest",
                    "log_excerpt": "curl /run?cmd=id 在原版返回 uid=0，修复版返回 400",
                },
            )
            check("登记本地验证", verification.status_code == 200, verification.text[:200])
            patch_after = client.get(f"/api/patches/{patch['id']}", headers=headers).json()
            check("补丁验证状态更新", patch_after["verification_state"] == "verified")

            overview = client.get("/api/overview", headers=headers).json()
            check("工作台统计可用", overview["scans"] >= 2 and overview["patches_accepted"] >= 1, str(overview))
    finally:
        site.shutdown()
        stub.shutdown()

    print()
    if failures:
        print("FAILED: {} checks".format(len(failures)))
        raise SystemExit(1)
    print("ALL CHECKS PASSED")
    shutil.rmtree(DATA_DIR, ignore_errors=True)


if __name__ == "__main__":
    main()
