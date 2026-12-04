"""Populate the local development database with a demo project.

Starts a deliberately vulnerable local site plus a stub OpenAI-compatible model,
then drives the real API through a complete flow: web scan -> source upload ->
source scan -> associate -> candidate patch.

Run from backend/:  .venv\\Scripts\\python.exe tests\\seed_demo.py
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
import zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ.setdefault("VULNHUNTER_ALLOW_PRIVATE_TARGETS", "1")
os.environ.setdefault("VULNHUNTER_INLINE_WORKER", "1")
os.environ.setdefault("VULNHUNTER_WORKER_POLL", "0.2")

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402

SITE_DIR = Path(tempfile.mkdtemp(prefix="vh-demo-site-"))
(SITE_DIR / "index.html").write_text(
    """<!doctype html>
<html>
<head><title>Aurora Notes</title></head>
<body>
<h1>Aurora Notes</h1>
<form method="get" action="/login">
  <input name="user" placeholder="user">
  <input type="password" name="password" placeholder="password">
  <button>登录</button>
</form>
<script src="http://cdn.example.com/analytics.js"></script>
</body>
</html>
""",
    encoding="utf-8",
)

SOURCE_CODE = (
    "import os\n"
    "from flask import Flask, request\n\n"
    "app = Flask(__name__)\n\n"
    "@app.route(\"/api/export\")\n"
    "def export():\n"
    "    target = request.args.get(\"target\", \"\")\n"
    "    os.system(\"tar -czf /tmp/export.tgz \" + target)\n"
    "    return \"/tmp/export.tgz\"\n"
)


class SiteHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE_DIR), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Set-Cookie", "session=demo; Path=/")
        super().end_headers()

    def log_message(self, *args) -> None:
        pass


class StubModelHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args) -> None:
        pass

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("content-length", 0))
        payload = json.loads(self.rfile.read(length) or b"{}")
        content = decide(payload.get("messages", []))
        body = json.dumps(
            {
                "id": "stub",
                "object": "chat.completion",
                "model": "stub-agent",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": json.dumps(content, ensure_ascii=False)},
                        "finish_reason": "stop",
                    }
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
            "summary": "对导出目标做白名单校验，避免拼接进 shell",
            "reason": "只在白名单目录内导出，并用参数列表调用，避免命令注入。",
            "edits": [
                {
                    "path": "app.py",
                    "search": '    os.system("tar -czf /tmp/export.tgz " + target)\n',
                    "replace": (
                        '    allowed = {"/var/data", "/var/backups"}\n'
                        "    if target not in allowed:\n"
                        '        return "blocked", 400\n'
                        '    os.system("tar -czf /tmp/export.tgz " + target)\n'
                    ),
                }
            ],
        }
    if len(messages) < 2:
        return {"action": "finish", "summary": ""}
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
                    "title": "命令注入：导出接口拼接用户输入",
                    "severity": "critical",
                    "category": "command-injection",
                    "summary": "export 处理函数把 target 参数拼进 os.system，攻击者可执行任意命令。",
                    "impact": "可读写服务器文件、执行任意系统命令。",
                    "remediation": "改用参数化调用并限制导出目录，不要拼接 shell 字符串。",
                    "location": "app.py",
                    "evidence": json.dumps(
                        [
                            {
                                "kind": "source",
                                "path": "app.py",
                                "snippet": '    os.system("tar -czf /tmp/export.tgz " + target)\n',
                            }
                        ]
                    ),
                },
            }
        return {"action": "finish", "summary": "已在 app.py 定位命令注入，并生成修复建议。"}

    match = re.search(r"目标：(http\S+)", first_user)
    target = match.group(1) if match else ""
    if turns == 0:
        return {"action": "run_tool", "tool": "passive_web_audit", "args": {"url": target}}
    return {"action": "finish", "summary": "已覆盖响应头、Cookie、表单提交方式与混合内容检查。"}


def wait(client: TestClient, scan_id: str, headers: dict) -> dict:
    for _ in range(120):
        detail = client.get(f"/api/scans/{scan_id}", headers=headers).json()
        if detail["status"] in ("completed", "failed", "cancelled"):
            return detail
        time.sleep(0.5)
    raise RuntimeError("scan timeout")


def main() -> None:
    site = ThreadingHTTPServer(("127.0.0.1", 8130), SiteHandler)
    stub = ThreadingHTTPServer(("127.0.0.1", 8131), StubModelHandler)
    threading.Thread(target=site.serve_forever, daemon=True).start()
    threading.Thread(target=stub.serve_forever, daemon=True).start()

    with TestClient(app) as client:
        login = client.post(
            "/api/auth/login", json={"email": "admin@vulnhunter.local", "password": "admin12345"}
        )
        if login.status_code != 200:
            raise SystemExit("请先启动一次后端以创建管理员账号")
        headers = {"Authorization": "Bearer " + login.json()["token"]}

        client.put(
            "/api/settings/provider",
            headers=headers,
            json={
                "provider": "openai",
                "base_url": "http://127.0.0.1:8131/v1",
                "model": "stub-agent",
                "api_key": "demo-key",
                "enable_exploitation": True,
            },
        )

        project = client.post(
            "/api/projects", headers=headers, json={"name": "Aurora Notes 演示", "description": "演示项目"}
        ).json()

        web = client.post(
            "/api/scans",
            headers=headers,
            json={
                "mode": "web",
                "project_id": project["id"],
                "target_url": "http://127.0.0.1:8130/",
                "objective": "检查登录页与静态资源配置是否存在可被利用的问题",
                "authorization_confirmed": True,
                "authorization_note": "本地演示站点",
            },
        ).json()
        wait(client, web["id"], headers)

        source_dir = Path(tempfile.mkdtemp(prefix="vh-demo-src-"))
        (source_dir / "app.py").write_text(SOURCE_CODE, encoding="utf-8")
        (source_dir / "templates").mkdir()
        (source_dir / "templates" / "login.html").write_text(
            '<form method="get" action="/login">\n<input type="password" name="password">\n</form>\n',
            encoding="utf-8",
        )
        archive = source_dir.parent / "aurora-notes.zip"
        with zipfile.ZipFile(str(archive), "w") as zf:
            for path in source_dir.rglob("*"):
                if path.is_file():
                    zf.write(str(path), path.relative_to(source_dir).as_posix())

        with open(archive, "rb") as handle:
            version = client.post(
                "/api/sources",
                headers=headers,
                files={"file": ("aurora-notes.zip", handle, "application/zip")},
                data={"project_id": project["id"]},
            ).json()

        source_scan = client.post(
            "/api/scans",
            headers=headers,
            json={
                "mode": "source",
                "project_id": project["id"],
                "source_version_id": version["id"],
                "objective": "重点检查命令执行与凭据处理",
                "authorization_confirmed": True,
            },
        ).json()
        wait(client, source_scan["id"], headers)

        findings = client.get(f"/api/findings?scan_id={source_scan['id']}", headers=headers).json()
        if findings:
            finding = findings[0]
            client.post(
                f"/api/findings/{finding['id']}/associate",
                headers=headers,
                json={"source_version_id": version["id"]},
            )
            patch = client.post(f"/api/findings/{finding['id']}/patches", headers=headers, json={})
            if patch.status_code == 200:
                print("补丁版本：v{} / {}".format(patch.json()["version_no"], patch.json()["apply_check"]))
            else:
                print("补丁生成失败：", patch.text[:200])

        print("演示数据就绪")
        print("  项目：{}".format(project["name"]))
        print("  网页审查：/scans/{}".format(web["id"]))
        print("  源码审查：/scans/{}".format(source_scan["id"]))
        print("  源码版本：{}".format(version["id"]))

    site.shutdown()
    stub.shutdown()


if __name__ == "__main__":
    main()
