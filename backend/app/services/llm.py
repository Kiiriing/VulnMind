from __future__ import annotations

import json
import re
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import httpx

from app.core.config import settings


class LLMError(RuntimeError):
    pass


@dataclass
class LLMConfig:
    provider: str = "openai"
    base_url: str = "https://api.openai.com/v1"
    model: str = "gpt-4o-mini"
    api_key: str = ""
    temperature: float = 0.2
    max_tokens: int = 4096
    timeout_seconds: int = 120


@dataclass
class LLMResult:
    content: str
    tokens_in: int = 0
    tokens_out: int = 0
    model: str = ""
    # 每次实际模型调用生成唯一回执标识，积分结算据此去重，避免重复扣分。
    call_id: str = field(default_factory=lambda: uuid.uuid4().hex)


class LLMClient:
    """OpenAI-compatible chat completions adapter (the only protocol in v0.1)."""

    def __init__(self, config: LLMConfig) -> None:
        self.config = config

    @property
    def ready(self) -> bool:
        return bool(self.config.api_key and self.config.base_url and self.config.model)

    def _endpoint(self, path: str) -> str:
        base = (self.config.base_url or "").rstrip("/")
        if base.endswith("/chat/completions"):
            return base
        return base + path

    def chat(
        self,
        messages: List[Dict[str, Any]],
        json_mode: bool = True,
        max_tokens: Optional[int] = None,
    ) -> LLMResult:
        if not self.ready:
            raise LLMError("尚未配置模型 API，请先在「模型设置」中填写服务地址、模型与 API Key")

        payload: Dict[str, Any] = {
            "model": self.config.model,
            "messages": messages,
            "temperature": self.config.temperature,
            "max_tokens": max_tokens or self.config.max_tokens,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}

        headers = {
            "Authorization": "Bearer {}".format(self.config.api_key),
            "Content-Type": "application/json",
        }
        url = self._endpoint("/chat/completions")
        try:
            with httpx.Client(timeout=self.config.timeout_seconds) as client:
                response = client.post(url, json=payload, headers=headers)
        except httpx.HTTPError as exc:
            raise LLMError("连接模型服务失败：{}".format(exc))

        if response.status_code >= 400:
            detail = response.text[:400]
            raise LLMError("模型服务返回 {}：{}".format(response.status_code, detail))
        try:
            data = response.json()
            content = data["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, ValueError):
            raise LLMError("模型返回结构无法解析")

        usage = data.get("usage") or {}
        return LLMResult(
            content=content,
            tokens_in=int(usage.get("prompt_tokens") or 0),
            tokens_out=int(usage.get("completion_tokens") or 0),
            model=data.get("model") or self.config.model,
        )  # call_id 由 dataclass 默认工厂为每次调用生成

    def test_connection(self) -> Dict[str, Any]:
        result = self.chat(
            [
                {"role": "system", "content": "You reply with JSON only."},
                {"role": "user", "content": 'Return {"ok": true}.'},
            ],
            json_mode=True,
            max_tokens=32,
        )
        return {"ok": True, "model": result.model, "sample": result.content[:200]}


def parse_json_object(text: str) -> Dict[str, Any]:
    """Extract the first JSON object from a model reply, tolerating code fences."""
    if not text:
        raise ValueError("模型返回为空")
    cleaned = text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        value = json.loads(cleaned)
        if isinstance(value, dict):
            return value
    except ValueError:
        pass

    start = cleaned.find("{")
    while start != -1:
        depth = 0
        in_string = False
        escape = False
        for offset in range(start, len(cleaned)):
            char = cleaned[offset]
            if in_string:
                if escape:
                    escape = False
                elif char == "\\":
                    escape = True
                elif char == '"':
                    in_string = False
                continue
            if char == '"':
                in_string = True
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    candidate = cleaned[start : offset + 1]
                    try:
                        value = json.loads(candidate)
                        if isinstance(value, dict):
                            return value
                    except ValueError:
                        break
        start = cleaned.find("{", start + 1)
    raise ValueError("模型输出不是合法 JSON")


def config_from_row(row: Any) -> LLMConfig:
    if row is None:
        return LLMConfig(
            base_url="https://api.openai.com/v1",
            model="gpt-4o-mini",
            api_key="",
            timeout_seconds=settings.llm_timeout_seconds,
        )
    from app.core.security import decrypt_secret

    return LLMConfig(
        provider=row.provider or "openai",
        base_url=row.base_url or "https://api.openai.com/v1",
        model=row.model or "gpt-4o-mini",
        api_key=decrypt_secret(row.api_key_enc) or "",
        temperature=float(row.temperature or 0.2),
        max_tokens=int(row.max_tokens or 4096),
        timeout_seconds=int(row.timeout_seconds or settings.llm_timeout_seconds),
    )
