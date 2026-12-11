"""Supervise one vLLM OpenAI server."""

from __future__ import annotations

import json
import os
import shlex
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .catalog import dir_has_weights
from .config import Settings
from .logs import Rings
from .procutil import spawn, terminate


def port_in_use(port: int, host: str = "127.0.0.1") -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.4):
            return True
    except OSError:
        return False


class Engine:
    def __init__(self, settings: Settings, rings: Rings, demo: bool = False):
        self.settings = settings
        self.rings = rings
        self.force_demo = demo
        self.lock = threading.RLock()
        self.proc: subprocess.Popen | None = None
        self.reader: threading.Thread | None = None
        self.health: threading.Thread | None = None
        self.state: dict[str, Any] = {
            "status": "stopped",
            "model": None,
            "model_name": None,
            "variant": None,
            "port": int(settings.engine_settings().get("backend_port") or 8000),
            "pid": None,
            "started_at": None,
            "ready_at": None,
            "error": None,
            "demo": False,
            "command": [],
            "last_line": None,
        }

    # -- reads ---------------------------------------------------------------
    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            data = dict(self.state)
        data["uptime"] = int(time.time() - data["started_at"]) if data.get("started_at") else 0
        data["backend_url"] = f"http://127.0.0.1:{data['port']}"
        data["log_cursor"] = self.rings.engine.counter
        return data

    def config(self, entry: dict[str, Any]) -> dict[str, Any]:
        base = self.settings.engine_settings()
        run = {**base, **entry.get("run", {})}
        run["backend_port"] = int(base.get("backend_port") or 8000)
        return run

    def command(self, entry: dict[str, Any], run: dict[str, Any]) -> list[str]:
        model_path = Path(entry["path"])
        python = self.settings.server_python()
        cmd = [
            python, "-m", "vllm.entrypoints.openai.api_server",
            "--model", str(model_path),
            "--served-model-name", entry["id"],
            "--host", "127.0.0.1",
            "--port", str(int(run.get("backend_port") or 8000)),
            "--tensor-parallel-size", str(int(run.get("tensor_parallel_size") or 1)),
            "--dtype", str(run.get("dtype") or "float16"),
            "--max-model-len", str(int(run.get("max_model_len") or 8192)),
            "--gpu-memory-utilization", f"{float(run.get('gpu_memory_utilization') or 0.9):.2f}",
            "--max-num-seqs", str(int(run.get("max_num_seqs") or 8)),
        ]
        if run.get("enable_prefix_caching", True):
            cmd.append("--enable-prefix-caching")
        if run.get("trust_remote_code", True):
            cmd.append("--trust-remote-code")
        if run.get("enforce_eager"):
            cmd.append("--enforce-eager")
        offload = float(run.get("cpu_offload_gb") or 0)
        if offload > 0:
            cmd.extend(["--cpu-offload-gb", f"{offload:g}"])
        if run.get("language_model_only") and entry.get("id") == "qwen4-35b-a3b":
            cmd.append("--language-model-only")
        tool_parser = str(entry.get("tool_parser") or "").strip()
        reasoning_parser = str(entry.get("reasoning_parser") or "").strip()
        if tool_parser:
            cmd.extend(["--enable-auto-tool-choice", "--tool-call-parser", tool_parser])
        if reasoning_parser:
            cmd.extend(["--reasoning-parser", reasoning_parser])
        extra = str(run.get("extra_args") or "").strip()
        if extra:
            cmd.extend(shlex.split(extra, posix=(os.name != "nt")))
        return cmd

    # -- lifecycle -----------------------------------------------------------
    def start(self, entry: dict[str, Any], run: dict[str, Any], demo: bool = False) -> dict[str, Any]:
        self.stop(quiet=True)
        if demo or self.force_demo:
            with self.lock:
                self.state.update({
                    "status": "ready", "model": entry["id"], "model_name": entry["name"],
                    "variant": entry["variant"]["id"], "pid": None,
                    "started_at": time.time(), "ready_at": time.time(), "error": None,
                    "demo": True, "command": [], "last_line": "Demo engine",
                })
            self.rings.engine.add("Demo engine started. Replies are simulated, no GPU is used.")
            return self.snapshot()

        if not dir_has_weights(Path(entry["path"])):
            raise ValueError("Download this build before loading it.")
        port = int(run.get("backend_port") or 8000)
        if port_in_use(port):
            raise ValueError(f"Port {port} is already in use. Stop the other server or change the backend port in Settings.")
        if not entry.get("path"):
            raise ValueError("Model path is missing.")

        command = self.command(entry, run)
        env = dict(os.environ)
        env["HF_HOME"] = str(self.settings.hf_home)
        env["PYTHONUNBUFFERED"] = "1"
        env["VLLM_NO_USAGE_STATS"] = "1"
        env["DO_NOT_TRACK"] = "1"
        token = str(self.settings.get().get("hf_token") or "").strip()
        if token:
            env["HF_TOKEN"] = token

        self.rings.engine.add("")
        self.rings.engine.add(f"=== {time.strftime('%Y-%m-%d %H:%M:%S')} starting {entry['id']} ({entry['variant']['id']}) ===")
        with self.lock:
            self.state.update({
                "status": "starting", "model": entry["id"], "model_name": entry["name"],
                "variant": entry["variant"]["id"], "port": port, "pid": None,
                "started_at": time.time(), "ready_at": None, "error": None,
                "demo": False, "command": command, "last_line": None,
            })
        try:
            self.proc = spawn(
                command,
                cwd=str(Path(__file__).resolve().parent.parent),
                env=env,
                log_path=str(self.settings.engine_log),
            )
        except Exception as exc:
            with self.lock:
                self.state.update({"status": "error", "error": str(exc)})
            return self.snapshot()
        with self.lock:
            self.state["pid"] = self.proc.pid
        self.reader = threading.Thread(target=self._read_logs, args=(self.proc,), daemon=True, name="vllm-log")
        self.reader.start()
        self.health = threading.Thread(target=self._watch, args=(self.proc, port), daemon=True, name="vllm-health")
        self.health.start()
        return self.snapshot()

    def stop(self, quiet: bool = False) -> dict[str, Any]:
        proc = self.proc
        if proc is None:
            with self.lock:
                self.state.update({
                    "status": "stopped", "pid": None, "ready_at": None,
                    "model": None, "model_name": None, "variant": None, "demo": False,
                })
            return self.snapshot()
        with self.lock:
            self.state["status"] = "stopping"
        if not quiet:
            self.rings.engine.add("Stopping vLLM...")
        terminate(proc)
        self.proc = None
        with self.lock:
            self.state.update({
                "status": "stopped", "pid": None, "ready_at": None,
                "model": None, "model_name": None, "variant": None, "demo": False,
            })
        if not quiet:
            self.rings.engine.add("vLLM stopped.")
        return self.snapshot()

    # -- background ----------------------------------------------------------
    def _read_logs(self, proc: subprocess.Popen) -> None:
        stream = proc.stdout
        if stream is None:
            return
        try:
            while True:
                line = stream.readline()
                if not line:
                    break
                for part in str(line).replace("\r", "\n").split("\n"):
                    if part.strip():
                        self.rings.engine.add(part)
                        with self.lock:
                            self.state["last_line"] = part.strip()[:400]
        except Exception:
            pass

    def _health_ok(self, port: int) -> bool:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2.0) as response:
                return 200 <= response.status < 300
        except Exception:
            return False

    def _watch(self, proc: subprocess.Popen, port: int) -> None:
        deadline = time.time() + 1800
        while time.time() < deadline:
            if proc.poll() is not None:
                tail = self.rings.engine.tail(14)
                with self.lock:
                    if self.proc is proc and self.state.get("status") not in ("stopped", "stopping"):
                        self.state.update({
                            "status": "error",
                            "error": f"vLLM exited with code {proc.returncode}.\n{tail}",
                            "pid": None,
                        })
                return
            if self._health_ok(port):
                with self.lock:
                    if self.proc is proc and self.state.get("status") == "starting":
                        self.state.update({
                            "status": "ready",
                            "ready_at": time.time(),
                            "error": None,
                        })
                self.rings.engine.add(f"vLLM is ready on http://127.0.0.1:{port}/v1")
                return
            time.sleep(2.0)
        with self.lock:
            if self.proc is proc and self.state.get("status") == "starting":
                self.state.update({
                    "status": "error",
                    "error": "vLLM did not become healthy within 30 minutes. Check the engine log.",
                })

    # -- helpers -------------------------------------------------------------
    def demo_load(self, entry: dict[str, Any]) -> dict[str, Any]:
        return self.start(entry, {}, demo=True)

    def effective(self, entry: dict[str, Any]) -> dict[str, Any]:
        return self.config(entry)

    def command_preview(self, entry: dict[str, Any]) -> str:
        run = self.config(entry)
        cmd = self.command(entry, run)
        return " ".join(shlex.quote(part) if os.name != "nt" else (f'"{part}"' if " " in part else part) for part in cmd)

    def log_cursor(self) -> int:
        return self.rings.engine.counter

    def dump_state(self) -> dict[str, Any]:
        return json.loads(json.dumps(self.snapshot()))
