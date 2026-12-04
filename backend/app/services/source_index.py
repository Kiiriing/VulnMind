from __future__ import annotations

import fnmatch
import io
import json
import os
import re
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.core.config import settings

LANGUAGE_BY_EXT = {
    ".py": "Python",
    ".js": "JavaScript",
    ".jsx": "JavaScript",
    ".mjs": "JavaScript",
    ".ts": "TypeScript",
    ".tsx": "TypeScript",
    ".vue": "Vue",
    ".java": "Java",
    ".kt": "Kotlin",
    ".go": "Go",
    ".rs": "Rust",
    ".rb": "Ruby",
    ".php": "PHP",
    ".cs": "C#",
    ".c": "C",
    ".h": "C",
    ".cpp": "C++",
    ".hpp": "C++",
    ".swift": "Swift",
    ".scala": "Scala",
    ".sql": "SQL",
    ".html": "HTML",
    ".htm": "HTML",
    ".ejs": "Template",
    ".hbs": "Template",
    ".jinja": "Template",
    ".jinja2": "Template",
    ".twig": "Template",
    ".j2": "Template",
    ".yml": "YAML",
    ".yaml": "YAML",
    ".json": "JSON",
    ".toml": "TOML",
    ".ini": "Config",
    ".conf": "Config",
    ".env": "Config",
    ".sh": "Shell",
    ".ps1": "PowerShell",
    ".dockerfile": "Docker",
    ".tf": "Terraform",
    ".md": "Markdown",
    ".txt": "Text",
}

SPECIAL_NAMES = {
    "Dockerfile": "Docker",
    "Makefile": "Make",
    "package.json": "JSON",
    "requirements.txt": "Text",
    ".env": "Config",
    "nginx.conf": "Config",
}

SKIP_DIRS = {
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "__pycache__",
    ".venv",
    "venv",
    "dist",
    "build",
    "target",
    ".next",
    ".idea",
    ".mypy_cache",
    ".pytest_cache",
}

MAX_FILE_BYTES = 1_500_000


class SourceError(ValueError):
    pass


def safe_join(root: Path, relative: str) -> Path:
    root_path = Path(root)
    candidate = (root_path / str(relative).replace("\\", "/")).resolve()
    root_resolved = root_path.resolve()
    if candidate != root_resolved and root_resolved not in candidate.parents:
        raise SourceError("路径越界：{}".format(relative))
    return candidate


def _decode_entry_name(info: zipfile.ZipInfo) -> str:
    """ZIP 未标记 UTF-8 时 zipfile 会按 cp437 解码，这里还原原始字节后按 UTF-8/GBK 重新解码。"""
    name = info.filename
    if info.flag_bits & 0x800:
        return name
    try:
        raw = name.encode("cp437")
    except UnicodeEncodeError:
        return name
    for encoding in ("utf-8", "gbk", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return name


def extract_zip(archive: Path, dest: Path) -> Dict[str, Any]:
    dest.mkdir(parents=True, exist_ok=True)
    max_files = settings.max_indexed_files * 3
    max_bytes = settings.max_extract_mb * 1024 * 1024
    skipped: List[Dict[str, Any]] = []
    file_count = 0
    total = 0
    index_files: List[Dict[str, Any]] = []
    index_skipped: List[Dict[str, Any]] = []
    languages: Dict[str, int] = {}
    indexed_bytes = 0
    dest_root = Path(dest).resolve()

    try:
        zf = zipfile.ZipFile(str(archive))
    except zipfile.BadZipFile:
        raise SourceError("上传的文件不是有效的 ZIP 压缩包")

    with zf:
        for info in zf.infolist():
            name = _decode_entry_name(info)
            if info.is_dir():
                continue
            if name.startswith("__MACOSX/") or name.endswith(".DS_Store"):
                continue
            normalized = name.replace("\\", "/")
            if normalized.startswith("/") or ".." in normalized.split("/"):
                skipped.append({"path": name, "reason": "拒绝越界路径"})
                continue
            mode = info.external_attr >> 16
            if mode & 0o170000 == 0o120000:
                skipped.append({"path": name, "reason": "拒绝符号链接"})
                continue
            if file_count + 1 > max_files:
                skipped.append({"path": name, "reason": "超过文件数量上限"})
                continue
            total += info.file_size
            if total > max_bytes:
                skipped.append({"path": name, "reason": "超过解压大小上限"})
                continue
            target = safe_join(dest, normalized)
            target.parent.mkdir(parents=True, exist_ok=True)
            sample = b""
            written = 0
            try:
                with zf.open(info) as src, open(str(target), "wb") as out:
                    while True:
                        chunk = src.read(65536)
                        if not chunk:
                            break
                        if len(sample) < 8192:
                            sample += chunk[: 8192 - len(sample)]
                        out.write(chunk)
                        written += len(chunk)
                file_count += 1
            except Exception as exc:
                skipped.append({"path": name, "reason": "解压失败：{}".format(exc)})
                continue

            # 边解压边建立索引，避免再次遍历整个目录
            relative = os.path.relpath(str(target), str(dest_root)).replace("\\", "/")
            parts = relative.split("/")
            if any(part in SKIP_DIRS for part in parts[:-1]):
                continue
            if written > MAX_FILE_BYTES:
                index_skipped.append({"path": relative, "reason": "文件超过 1.5MB"})
            elif _looks_binary(sample):
                index_skipped.append({"path": relative, "reason": "二进制文件"})
            elif len(index_files) >= settings.max_indexed_files:
                index_skipped.append({"path": relative, "reason": "超过索引文件上限"})
            else:
                language = detect_language(relative)
                languages[language] = languages.get(language, 0) + 1
                indexed_bytes += written
                index_files.append({"path": relative, "size": written, "language": language})

    index_files.sort(key=lambda item: item["path"])
    return {
        "file_count": file_count,
        "total_bytes": total,
        "skipped": skipped,
        "index": {
            "files": index_files,
            "skipped": index_skipped[:200],
            "skipped_count": len(index_skipped),
            "languages": languages,
            "file_count": len(index_files),
            "total_bytes": indexed_bytes,
        },
    }


def detect_language(path: str) -> str:
    name = os.path.basename(path)
    if name in SPECIAL_NAMES:
        return SPECIAL_NAMES[name]
    ext = os.path.splitext(name)[1].lower()
    return LANGUAGE_BY_EXT.get(ext, "Other")


def _looks_binary(sample: bytes) -> bool:
    if b"\x00" in sample:
        return True
    try:
        sample.decode("utf-8")
        return False
    except UnicodeDecodeError:
        return True


def build_index(root: Path) -> Dict[str, Any]:
    files: List[Dict[str, Any]] = []
    skipped: List[Dict[str, Any]] = []
    languages: Dict[str, int] = {}
    total_bytes = 0

    for current, dirnames, filenames in os.walk(str(root)):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for filename in filenames:
            full = Path(current) / filename
            relative = full.relative_to(root).as_posix()
            try:
                size = full.stat().st_size
            except OSError:
                skipped.append({"path": relative, "reason": "无法读取文件大小"})
                continue
            if size > MAX_FILE_BYTES:
                skipped.append({"path": relative, "reason": "文件超过 1.5MB"})
                continue
            try:
                with open(str(full), "rb") as handle:
                    sample = handle.read(8192)
            except OSError as exc:
                skipped.append({"path": relative, "reason": "读取失败：{}".format(exc)})
                continue
            if _looks_binary(sample):
                skipped.append({"path": relative, "reason": "二进制文件"})
                continue
            if len(files) >= settings.max_indexed_files:
                skipped.append({"path": relative, "reason": "超过索引文件上限"})
                continue
            language = detect_language(relative)
            languages[language] = languages.get(language, 0) + 1
            total_bytes += size
            files.append({"path": relative, "size": size, "language": language})

    files.sort(key=lambda item: item["path"])
    return {
        "files": files,
        "skipped": skipped[:200],
        "skipped_count": len(skipped),
        "languages": languages,
        "file_count": len(files),
        "total_bytes": total_bytes,
    }


def save_index(root: Path, index: Dict[str, Any]) -> Path:
    path = root.parent / "index.json"
    with open(str(path), "w", encoding="utf-8") as handle:
        json.dump(index, handle, ensure_ascii=False)
    return path


def load_index(root: Path) -> Dict[str, Any]:
    path = root.parent / "index.json"
    if not path.exists():
        return build_index(root)
    with open(str(path), "r", encoding="utf-8") as handle:
        return json.load(handle)


def read_file_slice(
    root: Path, relative: str, start: int = 1, end: int = 200
) -> Dict[str, Any]:
    target = safe_join(root, relative)
    if not target.exists() or not target.is_file():
        raise SourceError("文件不存在：{}".format(relative))
    with open(str(target), "r", encoding="utf-8", errors="replace") as handle:
        lines = handle.readlines()
    start = max(1, int(start))
    end = max(start, min(int(end), start + 400))
    chunk = lines[start - 1 : end]
    content = "".join(chunk)
    truncated = end < len(lines)
    if len(content) > 80000:
        content = content[:80000]
        truncated = True
    return {
        "path": relative,
        "language": detect_language(relative),
        "content": content,
        "line_start": start,
        "line_end": min(end, len(lines)),
        "line_count": len(lines),
        "truncated": truncated,
    }


def locate_snippet(root: Path, relative: str, snippet: str) -> Optional[Tuple[int, int]]:
    """Find the first exact occurrence of a snippet and return its 1-based line range."""
    try:
        target = safe_join(root, relative)
    except SourceError:
        return None
    if not target.is_file():
        return None
    with open(str(target), "r", encoding="utf-8", errors="replace") as handle:
        text = handle.read()
    needle = (snippet or "").strip()
    if not needle:
        return None
    index = text.find(needle)
    if index < 0:
        collapsed = re.sub(r"\s+", " ", needle)
        for match in re.finditer(re.escape(collapsed[:120]), re.sub(r"\s+", " ", text)):
            approx = match.start()
            line_start = text.count("\n", 0, approx) + 1
            return line_start, line_start + collapsed.count("\n")
        return None
    line_start = text.count("\n", 0, index) + 1
    line_end = line_start + needle.count("\n")
    return line_start, line_end


def grep_source(
    root: Path, pattern: str, glob: str = "", limit: int = 20
) -> List[Dict[str, Any]]:
    try:
        regex = re.compile(pattern)
    except re.error as exc:
        raise SourceError("正则表达式不合法：{}".format(exc))
    index = load_index(root)
    results: List[Dict[str, Any]] = []
    limit = max(1, min(int(limit or 20), 60))
    for entry in index.get("files", []):
        relative = entry["path"]
        if glob and not fnmatch.fnmatch(relative, glob):
            continue
        try:
            target = safe_join(root, relative)
            with open(str(target), "r", encoding="utf-8", errors="replace") as handle:
                for number, line in enumerate(handle, start=1):
                    if regex.search(line):
                        results.append(
                            {
                                "path": relative,
                                "line": number,
                                "text": line.strip()[:400],
                            }
                        )
                        if len(results) >= limit:
                            return results
        except (SourceError, OSError):
            continue
    return results
