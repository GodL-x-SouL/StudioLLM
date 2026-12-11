"""Hugging Face downloads with live progress that survives the UI closing."""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Any, Callable

from . import catalog as catalog_mod
from .config import Settings
from .procutil import spawn, terminate

IGNORE = [
    "*.md", "*.png", "*.jpg", "*.jpeg", "*.gif", "*.webp", "*.mp4", "*.webm",
    "*.pdf", "*.gguf", "*.onnx", "*.tflite", "*.mlx", "*.ckpt",
    "*.ot", "*.h5", "*.msgpack", "*.pth",
]

MARKER = ".studiolm-complete.json"


def _ignored(name: str) -> bool:
    low = name.lower()
    return any(
        low.endswith(suffix[1:])
        for suffix in IGNORE
        if suffix.startswith("*.")
    )


class Downloads:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.lock = threading.RLock()
        self.states: dict[str, dict[str, Any]] = {}
        self.procs: dict[str, Any] = {}
        self.cancel_flags: dict[str, bool] = {}
        self.root = Path(__file__).resolve().parent.parent

    # -- public --------------------------------------------------------------
    def status(self, model_id: str) -> dict[str, Any]:
        with self.lock:
            state = dict(self.states.get(model_id) or {})
        if not state:
            return {"state": "idle"}
        return state

    def active_id(self) -> str | None:
        with self.lock:
            for key, state in self.states.items():
                if state.get("state") in ("starting", "downloading", "verifying", "cancelling"):
                    return key
        return None

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {key: dict(value) for key, value in self.states.items()}

    def start(self, entry: dict[str, Any], variant_id: str | None = None) -> dict[str, Any]:
        variant_id = variant_id or entry["variant"]["id"]
        variant = next((v for v in entry["variants"] if v["id"] == variant_id), None)
        if not variant:
            raise ValueError("Unknown model variant.")
        busy = self.active_id()
        if busy:
            raise ValueError(f"{busy} is already downloading. Wait for it to finish.")
        dest = catalog_mod.variant_dir(self.settings.models_dir, entry["id"], variant_id)
        if (dest / MARKER).is_file():
            raise ValueError("That build is already downloaded.")
        dest.mkdir(parents=True, exist_ok=True)
        with self.lock:
            self.cancel_flags[entry["id"]] = False
            self.states[entry["id"]] = {
                "state": "starting",
                "variant": variant_id,
                "repo": variant["repo"],
                "bytes_done": catalog_mod.dir_bytes(dest),
                "bytes_total": int(float(variant.get("size_gb") or 0) * 1e9),
                "speed_bps": 0,
                "started_at": time.time(),
                "error": None,
                "path": str(dest),
            }
        threading.Thread(
            target=self._run,
            args=(entry, variant, dest, variant_id),
            daemon=True,
            name=f"download-{entry['id']}",
        ).start()
        return self.status(entry["id"])

    def cancel(self, model_id: str) -> dict[str, Any]:
        with self.lock:
            self.cancel_flags[model_id] = True
            state = self.states.get(model_id)
            if state and state.get("state") in ("starting", "downloading", "verifying"):
                state["state"] = "cancelling"
            proc = self.procs.get(model_id)
        if proc is not None:
            terminate(proc)
        return self.status(model_id)

    # -- worker --------------------------------------------------------------
    def _run(self, entry: dict[str, Any], variant: dict[str, Any], dest: Path, variant_id: str) -> None:
        total = self._total_bytes(variant)
        with self.lock:
            state = self.states.get(entry["id"])
            if state is None:
                return
            state["bytes_total"] = total
            if self.cancel_flags.get(entry["id"]):
                state["state"] = "cancelled"
                return
            state["state"] = "downloading"

        env = dict(os.environ)
        env["PYTHONPATH"] = str(self.root) + os.pathsep + env.get("PYTHONPATH", "")
        env["HF_HOME"] = str(self.settings.hf_home)
        env["HF_HUB_DISABLE_TELEMETRY"] = "1"
        env["PYTHONUNBUFFERED"] = "1"
        token = str(self.settings.get().get("hf_token") or "").strip()
        if token:
            env["HF_TOKEN"] = token

        log_path = self.settings.logs_dir / f"download-{entry['id']}.log"
        command = [
            self.settings.server_python(), "-m", "studio.download_worker",
            variant["repo"], str(dest), str(self.settings.hf_home),
        ]
        try:
            proc = spawn(command, cwd=str(self.root), env=env, log_path=str(log_path))
        except Exception as exc:
            with self.lock:
                self.states[entry["id"]].update({"state": "error", "error": str(exc)})
            return
        with self.lock:
            self.procs[entry["id"]] = proc

        started = time.time()
        last_bytes = catalog_mod.dir_bytes(dest)
        last_time = time.time()
        speed = 0.0
        while True:
            if self.cancel_flags.get(entry["id"]):
                terminate(proc)
                with self.lock:
                    self.states[entry["id"]].update({"state": "cancelled", "speed_bps": 0})
                break
            code = proc.poll()
            now = time.time()
            done = catalog_mod.dir_bytes(dest)
            elapsed = max(0.001, now - last_time)
            delta = max(0, done - last_bytes)
            instant = delta / elapsed
            speed = instant if speed == 0 else (speed * 0.65 + instant * 0.35)
            last_bytes, last_time = done, now
            with self.lock:
                state = self.states.get(entry["id"])
                if state is None:
                    break
                state["bytes_done"] = done
                state["speed_bps"] = round(speed)
                state["eta_seconds"] = int((max(0, total - done)) / speed) if speed > 1 else None
            if code is not None:
                ok = code == 0 and catalog_mod.dir_has_weights(dest) and not self._has_incomplete(dest)
                if ok:
                    with self.lock:
                        self.states[entry["id"]].update({
                            "state": "complete",
                            "bytes_done": catalog_mod.dir_bytes(dest),
                            "bytes_total": catalog_mod.dir_bytes(dest),
                            "speed_bps": 0,
                            "eta_seconds": 0,
                            "finished_at": time.time(),
                            "seconds": round(time.time() - started, 1),
                        })
                else:
                    tail = self._tail(log_path)
                    with self.lock:
                        self.states[entry["id"]].update({
                            "state": "error",
                            "error": tail or f"Downloader exited with code {code}.",
                            "speed_bps": 0,
                        })
                break
            time.sleep(1.0)
        with self.lock:
            self.procs.pop(entry["id"], None)

    def _total_bytes(self, variant: dict[str, Any]) -> int:
        try:
            from huggingface_hub import HfApi
            info = HfApi().model_info(
                variant["repo"],
                files_metadata=True,
                token=str(self.settings.get().get("hf_token") or "").strip() or None,
            )
            total = 0
            for sibling in info.siblings or []:
                if _ignored(sibling.rfilename or ""):
                    continue
                total += int(sibling.size or 0)
            if total > 0:
                return total
        except Exception:
            pass
        return int(float(variant.get("size_gb") or 0) * 1e9)

    @staticmethod
    def _has_incomplete(path: Path) -> bool:
        for root, _dirs, files in os.walk(path):
            for name in files:
                if name.endswith(".incomplete") or name.endswith(".part"):
                    return True
        return False

    @staticmethod
    def _tail(path: Path, lines: int = 6) -> str:
        try:
            content = path.read_text(encoding="utf-8", errors="replace").splitlines()
            return "\n".join(content[-lines:]).strip()[-1200:]
        except Exception:
            return ""
