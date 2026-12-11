"""Settings and on-disk layout.

Everything the studio remembers lives in one JSON file. Relative paths in the
file are resolved against the data directory, so a Kaggle run can move the
whole workspace by passing --data-dir.
"""

from __future__ import annotations

import copy
import json
import os
import secrets
import threading
from pathlib import Path
from typing import Any

DEFAULTS: dict[str, Any] = {
    "access_key": "",
    "require_key_local": False,
    "models_dir": "",
    "hf_home": "",
    "hf_token": "",
    "theme": "dark",
    "engine": {
        "python": "",
        "backend_port": 8000,
        "tensor_parallel_size": 2,
        "dtype": "float16",
        "max_model_len": 8192,
        "gpu_memory_utilization": 0.92,
        "max_num_seqs": 8,
        "enable_prefix_caching": True,
        "trust_remote_code": True,
        "enforce_eager": True,
        "cpu_offload_gb": 0,
        "extra_args": "",
    },
    "tunnel": {"auto_start": False},
}

_KEY_PREFIX = "sk-studio-"


def default_data_dir() -> Path:
    env = os.environ.get("STUDIO_DATA_DIR")
    if env:
        return Path(env).expanduser().resolve()
    if Path("/kaggle/working").is_dir():
        return Path("/kaggle/working/studiolm-data")
    return Path(__file__).resolve().parent.parent / "data"


def _merge(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(base)
    for key, value in (patch or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def _write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def new_access_key() -> str:
    return _KEY_PREFIX + secrets.token_hex(12)


class Settings:
    def __init__(self, data_dir: str | Path | None = None):
        self.data_dir = Path(data_dir).expanduser().resolve() if data_dir else default_data_dir()
        self.path = self.data_dir / "settings.json"
        self._lock = threading.RLock()
        self.values = self._load()
        if not self.values.get("access_key"):
            self.values["access_key"] = new_access_key()
            self.save()
        self.ensure_dirs()

    # -- files ---------------------------------------------------------------
    def _load(self) -> dict[str, Any]:
        if self.path.exists():
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
                return _merge(DEFAULTS, raw if isinstance(raw, dict) else {})
            except Exception:
                pass
        return copy.deepcopy(DEFAULTS)

    def save(self) -> None:
        with self._lock:
            _write_json(self.path, self.values)

    def ensure_dirs(self) -> None:
        for path in (
            self.data_dir,
            self.logs_dir,
            self.models_dir,
            self.hf_home,
            self.data_dir / "bin",
        ):
            path.mkdir(parents=True, exist_ok=True)

    # -- access --------------------------------------------------------------
    def get(self) -> dict[str, Any]:
        with self._lock:
            return copy.deepcopy(self.values)

    def patch(self, partial: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self.values = _merge(self.values, partial or {})
            if not self.values.get("access_key"):
                self.values["access_key"] = new_access_key()
            self.save()
            self.ensure_dirs()
            return self.get()

    def regenerate_key(self) -> str:
        with self._lock:
            self.values["access_key"] = new_access_key()
            self.save()
            return self.values["access_key"]

    @property
    def access_key(self) -> str:
        return str(self.values.get("access_key") or "")

    # -- paths ---------------------------------------------------------------
    def _resolve(self, value: str, fallback: Path) -> Path:
        text = str(value or "").strip()
        if not text:
            return fallback
        path = Path(text).expanduser()
        return path if path.is_absolute() else (self.data_dir / path).resolve()

    @property
    def models_dir(self) -> Path:
        return self._resolve(self.values.get("models_dir", ""), self.data_dir / "models")

    @property
    def hf_home(self) -> Path:
        return self._resolve(self.values.get("hf_home", ""), self.data_dir / "hf")

    @property
    def logs_dir(self) -> Path:
        return self.data_dir / "logs"

    @property
    def catalog_path(self) -> Path:
        return self.data_dir / "catalog.json"

    @property
    def engine_log(self) -> Path:
        return self.logs_dir / "engine.log"

    @property
    def tunnel_log(self) -> Path:
        return self.logs_dir / "tunnel.log"

    def engine_settings(self) -> dict[str, Any]:
        with self._lock:
            return copy.deepcopy(self.values.get("engine", {}))

    def server_python(self) -> str:
        """Python used to launch vLLM. Empty means the studio's own interpreter."""
        chosen = str(self.values.get("engine", {}).get("python") or "").strip()
        if chosen:
            return os.path.expanduser(chosen)
        return os.environ.get("STUDIO_PYTHON") or __import__("sys").executable
