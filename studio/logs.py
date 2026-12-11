"""Small in-memory log buffers with cursors for the UI."""

from __future__ import annotations

import re
import threading
import time
from collections import deque
from typing import Any

ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def clean(value: str) -> str:
    return ANSI.sub("", str(value)).replace("\x00", "")


class LogRing:
    def __init__(self, name: str, maxlen: int = 4000):
        self.name = name
        self.lines: deque[dict[str, Any]] = deque(maxlen=maxlen)
        self.counter = 0
        self.lock = threading.RLock()

    def add(self, text: str) -> None:
        line = clean(text).rstrip()
        if not line:
            return
        with self.lock:
            self.counter += 1
            self.lines.append({"n": self.counter, "t": round(time.time(), 3), "line": line[:4000]})

    def add_block(self, text: str) -> None:
        for part in str(text).replace("\r\n", "\n").replace("\r", "\n").split("\n"):
            self.add(part)

    def since(self, cursor: int = 0, limit: int = 600) -> dict[str, Any]:
        with self.lock:
            items = [item for item in self.lines if item["n"] > int(cursor or 0)]
            return {
                "source": self.name,
                "cursor": self.counter,
                "lines": items[-limit:],
                "total": self.counter,
            }

    def tail(self, count: int = 40) -> str:
        with self.lock:
            return "\n".join(item["line"] for item in list(self.lines)[-count:])


class Rings:
    def __init__(self):
        self.engine = LogRing("engine")
        self.tunnel = LogRing("tunnel")
        self.server = LogRing("server")
        self.download = LogRing("download")

    def get(self, name: str) -> LogRing:
        return getattr(self, name, self.server)
