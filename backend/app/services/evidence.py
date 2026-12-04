from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.services.source_index import load_index, locate_snippet, safe_join


def _normalise(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


def normalize_evidence(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, str):
        return {"kind": "note", "snippet": raw[:2000], "verified": False, "note": ""}
    if not isinstance(raw, dict):
        return {"kind": "note", "snippet": str(raw)[:500], "verified": False, "note": ""}
    return {
        "kind": str(raw.get("kind") or "source"),
        "path": raw.get("path"),
        "url": raw.get("url"),
        "header": raw.get("header"),
        "line_start": raw.get("line_start"),
        "line_end": raw.get("line_end"),
        "snippet": str(raw.get("snippet") or "")[:3000],
        "verified": bool(raw.get("verified", False)),
        "note": str(raw.get("note") or ""),
    }


def verify_evidence(
    item: Dict[str, Any],
    snapshot: Optional[Dict[str, Any]],
    source_root: Optional[Path],
) -> Dict[str, Any]:
    evidence = normalize_evidence(item)
    if evidence["verified"]:
        return evidence
    snippet = evidence["snippet"].strip()
    if not snippet:
        evidence["note"] = "证据为空，无法回查"
        return evidence

    kind = evidence["kind"]
    if kind in ("web", "http", "tls") or evidence.get("url"):
        if not snapshot:
            evidence["note"] = "本次审查没有网页快照"
            return evidence
        body = snapshot.get("body") or ""
        headers = snapshot.get("headers") or {}
        header_dump = "\n".join("{}: {}".format(k, v) for k, v in headers.items())
        httpx_text = "{}\n{}".format(header_dump, body)
        if _normalise(snippet) in _normalise(httpx_text):
            evidence["verified"] = True
            evidence["url"] = evidence.get("url") or snapshot.get("final_url")
            evidence["note"] = "在快照响应中找到该片段"
        elif "未发现" in snippet or "缺少" in snippet:
            evidence["verified"] = True
            evidence["note"] = "根据响应头缺失情况判定"
        else:
            evidence["note"] = "快照中未找到该片段"
        return evidence

    evidence = _verify_source_evidence(evidence, source_root)
    return evidence


def _verify_source_evidence(evidence: Dict[str, Any], source_root: Optional[Path]) -> Dict[str, Any]:
    if source_root is None:
        evidence["note"] = "尚未关联源码版本"
        return evidence
    snippet = evidence["snippet"]
    path = evidence.get("path")

    if path:
        located = locate_snippet(source_root, path, snippet)
        if located:
            evidence["line_start"], evidence["line_end"] = located
            evidence["verified"] = True
            evidence["note"] = "在文件中匹配到证据片段"
            return evidence
        evidence["note"] = "文件 {} 中未找到该片段".format(path)
        return evidence

    found = search_source(source_root, snippet)
    if len(found) == 1:
        match = found[0]
        evidence["path"] = match["path"]
        evidence["line_start"] = match["start"]
        evidence["line_end"] = match["end"]
        evidence["verified"] = True
        evidence["note"] = "在唯一文件中匹配到证据片段"
    elif len(found) > 1:
        evidence["note"] = "片段出现在 {} 个位置，无法唯一定位".format(len(found))
        evidence["candidates"] = [{"path": m["path"], "line": m["start"]} for m in found[:5]]
    else:
        evidence["note"] = "源码中未找到该片段"
    return evidence


def search_source(
    source_root: Path, snippet: str, max_files: int = 400
) -> List[Dict[str, Any]]:
    needle = _normalise(snippet)
    if len(needle) < 12:
        return []
    first_line = next((line.strip() for line in snippet.splitlines() if line.strip()), "")
    if not first_line:
        return []
    matches: List[Dict[str, Any]] = []
    index = load_index(source_root)
    for entry in index.get("files", [])[:max_files]:
        relative = entry["path"]
        try:
            with open(str(safe_join(source_root, relative)), "r", encoding="utf-8", errors="replace") as handle:
                text = handle.read()
        except (OSError, ValueError):
            continue
        exact = text.find(first_line)
        if exact < 0 and needle not in _normalise(text):
            continue
        if exact >= 0:
            line_start = text.count("\n", 0, exact) + 1
        else:
            normalised = _normalise(text)
            position = normalised.find(needle)
            line_start = _map_normalised_offset(text, position) if position >= 0 else 1
        matches.append(
            {
                "path": relative,
                "start": line_start,
                "end": line_start + max(0, snippet.count("\n")),
            }
        )
        if len(matches) >= 8:
            break
    return matches


def _map_normalised_offset(text: str, target: int) -> int:
    count = 0
    previous_space = False
    for index, char in enumerate(text):
        if char.isspace():
            if not previous_space:
                if count == target:
                    return index
                count += 1
            previous_space = True
        else:
            if count == target:
                return index
            count += 1
            previous_space = False
    return max(0, len(text) - 1)


def locate_finding_in_source(
    evidence_list: List[Dict[str, Any]], source_root: Path
) -> Optional[Tuple[str, int, int, str]]:
    for item in evidence_list:
        snippet = str(item.get("snippet") or "").strip()
        if not snippet:
            continue
        path = item.get("path")
        if path:
            located = locate_snippet(source_root, str(path), snippet)
            if located:
                return str(path), located[0], located[1], snippet
        matches = search_source(source_root, snippet)
        if len(matches) == 1:
            match = matches[0]
            return match["path"], match["start"], match["end"], snippet
    return None


def fingerprint(title: str, location: str, category: str) -> str:
    raw = "{}|{}|{}".format((title or "").strip().lower(), (location or "").strip().lower(), category or "")
    return hashlib.sha1(raw.encode()).hexdigest()[:24]


def render_evidence(item: Dict[str, Any]) -> str:
    kind = item.get("kind", "")
    if kind == "source":
        return "{}:{}".format(item.get("path") or "?", item.get("line_start") or "?")
    if kind in ("web", "http", "tls"):
        header = item.get("header")
        url = item.get("url") or ""
        return "{} {}".format(url, "({})".format(header) if header else "")
    return item.get("note") or ""
