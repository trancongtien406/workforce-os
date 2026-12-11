"""Structured JSON-lines logging for every stage, with secrets masked.

Each line: {"ts": local ISO time with ms, "stage": tap|ax|vad|stt|llm|tts|blackhole|pipeline|config, "event": ..., ...}.
The DeepSeek key is never written: any registered secret and anything shaped like an API key is replaced first.
"""
from __future__ import annotations

import json
import os
import re
import threading
from datetime import datetime
from pathlib import Path

_KEYLIKE = re.compile(r"\b(sk-[A-Za-z0-9_\-]{6,}|Bearer\s+[A-Za-z0-9._\-]{8,})")


def mask(text: str, secrets: list[str] | tuple[str, ...] = ()) -> str:
    for secret in secrets:
        if secret and len(secret) >= 4:
            text = text.replace(secret, mask_key(secret))
    return _KEYLIKE.sub(lambda m: "Bearer ***" if m.group(0).startswith("Bearer") else mask_key(m.group(0)), text)


def mask_key(key: str) -> str:
    """'sk-abc…' -> 'sk-***(len 35)': enough to tell a key is set, nothing of it beyond the prefix."""
    if not key:
        return "(none)"
    prefix = "sk-" if key.startswith("sk-") else ""
    return f"{prefix}***(len {len(key)})"


class Log:
    def __init__(self, path: Path, secrets: list[str] | None = None, echo: bool = False):
        self.path = path
        self.secrets = [s for s in (secrets or []) if s]
        self.echo = echo
        self._lock = threading.Lock()
        path.parent.mkdir(parents=True, exist_ok=True)

    def add_secret(self, secret: str) -> None:
        if secret:
            self.secrets.append(secret)

    def __call__(self, stage: str, event: str, **fields) -> dict:
        line = {"ts": datetime.now().astimezone().isoformat(timespec="milliseconds"), "stage": stage, "event": event, **fields}
        text = mask(json.dumps(line, ensure_ascii=False, default=str), self.secrets)
        with self._lock:
            with open(self.path, "a", encoding="utf-8") as handle:
                handle.write(text + "\n")
        if self.echo:
            print(text, flush=True)
        return json.loads(text)


def default_home() -> Path:
    return Path(os.environ.get("ZALO_CALL_HOME", str(Path.home() / "wfos-cua" / "zalo-call")))


def log_path(home: Path) -> Path:
    return home / "logs" / f"zalo-call-{datetime.now():%Y%m%d}.log"
