"""Process helpers that behave on both Linux and Windows."""

from __future__ import annotations

import os
import signal
import subprocess
import time


def spawn(command: list[str], *, cwd: str | None = None, env: dict[str, str] | None = None,
          log_path: str | None = None) -> subprocess.Popen:
    """Start a child in its own process group so its workers come down with it."""
    kwargs: dict = {
        "cwd": cwd,
        "env": env,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.STDOUT,
        "bufsize": 1,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    if log_path:
        kwargs["stdout"] = open(log_path, "a", encoding="utf-8", buffering=1)
        kwargs["stderr"] = subprocess.STDOUT
    return subprocess.Popen(command, **kwargs)


def terminate(proc: subprocess.Popen | None, timeout: float = 12.0) -> None:
    if proc is None or proc.poll() is not None:
        return
    pid = proc.pid
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                capture_output=True, timeout=8,
            )
        else:
            try:
                os.killpg(os.getpgid(pid), signal.SIGTERM)
            except ProcessLookupError:
                return
    except Exception:
        pass
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            return
        time.sleep(0.15)
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, timeout=8)
        else:
            os.killpg(os.getpgid(pid), signal.SIGKILL)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def python_ok(python: str, timeout: float = 12.0) -> dict:
    try:
        result = subprocess.run(
            [python, "-c", "import sys; print(sys.version.split()[0])"],
            capture_output=True, text=True, timeout=timeout,
        )
        if result.returncode != 0:
            return {"ok": False, "error": (result.stderr or result.stdout or "").strip()[-400:]}
        return {"ok": True, "version": (result.stdout or "").strip()}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def vllm_version(python: str, timeout: float = 25.0) -> dict:
    try:
        result = subprocess.run(
            [python, "-c", "import vllm; print(vllm.__version__)"],
            capture_output=True, text=True, timeout=timeout,
        )
        if result.returncode != 0:
            return {"installed": False, "error": (result.stderr or result.stdout or "").strip()[-500:]}
        return {"installed": True, "version": (result.stdout or "").strip()}
    except Exception as exc:
        return {"installed": False, "error": str(exc)}
