"""Cloudflare quick tunnels, with an automatic cloudflared download."""

from __future__ import annotations

import os
import platform
import re
import shutil
import stat
import tarfile
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any

from .config import Settings
from .logs import Rings
from .procutil import spawn, terminate

URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com\b")


class TunnelCancelled(Exception):
    """Raised inside a worker when the tunnel is stopped mid-start."""


ASSETS = {
    ("linux", "x86_64"): "cloudflared-linux-amd64",
    ("linux", "amd64"): "cloudflared-linux-amd64",
    ("linux", "aarch64"): "cloudflared-linux-arm64",
    ("linux", "arm64"): "cloudflared-linux-arm64",
    ("windows", "amd64"): "cloudflared-windows-amd64.exe",
    ("windows", "x86_64"): "cloudflared-windows-amd64.exe",
    ("darwin", "x86_64"): "cloudflared-darwin-amd64.tgz",
    ("darwin", "arm64"): "cloudflared-darwin-arm64.tgz",
}


class Tunnel:
    def __init__(self, settings: Settings, rings: Rings, origin_port: int):
        self.settings = settings
        self.rings = rings
        self.origin_port = int(origin_port)
        self.lock = threading.RLock()
        self.proc = None
        self.thread = None
        self.binary: str | None = None
        self.epoch = 0
        self.state: dict[str, Any] = {
            "status": "idle",
            "url": None,
            "api_url": None,
            "error": None,
            "installed": False,
            "binary": None,
            "pid": None,
            "started_at": None,
            "connected_at": None,
            "download": None,
        }

    # -- reads ---------------------------------------------------------------
    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            data = dict(self.state)
        data["installed"] = bool(data.get("installed") or self.binary or self.find_binary())
        data["origin"] = f"http://127.0.0.1:{self.origin_port}"
        return data

    def find_binary(self) -> str | None:
        env = os.environ.get("CLOUDFLARED_BIN")
        if env and Path(env).is_file():
            return str(Path(env))
        name = "cloudflared.exe" if os.name == "nt" else "cloudflared"
        local = self.settings.data_dir / "bin" / name
        if local.is_file():
            return str(local)
        found = shutil.which("cloudflared")
        return found

    def _set(self, **patch: Any) -> None:
        with self.lock:
            self.state.update(patch)

    # -- lifecycle -----------------------------------------------------------
    def start(self) -> dict[str, Any]:
        with self.lock:
            if self.state["status"] in ("installing", "starting", "connecting", "connected"):
                return self.snapshot()
            self.epoch += 1
            epoch = self.epoch
            self.state.update({
                "status": "starting", "error": None, "url": None, "api_url": None,
                "started_at": time.time(), "connected_at": None,
            })
        self.rings.tunnel.add("")
        self.rings.tunnel.add(f"=== {time.strftime('%Y-%m-%d %H:%M:%S')} starting Cloudflare quick tunnel ===")
        self.thread = threading.Thread(target=self._start, args=(epoch,), daemon=True, name="cloudflared")
        self.thread.start()
        return self.snapshot()

    def _alive(self, epoch: int) -> bool:
        with self.lock:
            return self.epoch == epoch

    def _start(self, epoch: int) -> None:
        if not self._alive(epoch):
            return
        try:
            binary = self.find_binary()
            if not binary:
                self._set(status="installing", download={"done": 0, "total": 0})
                binary = self._install(epoch)
            if not self._alive(epoch):
                return
            self.binary = binary
            self._set(installed=True, binary=binary, status="starting")
            cmd = [
                binary, "tunnel",
                "--url", f"http://127.0.0.1:{self.origin_port}",
                "--no-autoupdate",
                "--loglevel", "info",
            ]
            with self.lock:
                if not self._alive(epoch):
                    return
                self.proc = spawn(cmd, cwd=str(self.settings.data_dir), env=dict(os.environ))
                proc = self.proc
                self.state["pid"] = proc.pid
            threading.Thread(
                target=self._read_logs, args=(proc, epoch), daemon=True, name="cloudflared-log"
            ).start()
            deadline = time.time() + 90
            found_at = None
            while time.time() < deadline:
                if not self._alive(epoch) or self.proc is not proc:
                    return
                if proc.poll() is not None:
                    if self._alive(epoch) and self.state["status"] != "stopping":
                        self._set(
                            status="error",
                            error="cloudflared stopped before the link was ready. Check the tunnel log.",
                        )
                    return
                status = self.state["status"]
                if status == "connected":
                    return
                if status == "connecting" and found_at is None:
                    found_at = time.time()
                if found_at and time.time() - found_at > 25 and status == "connecting":
                    # The URL is usable even if the registration line was missed.
                    self._set(status="connected", connected_at=time.time())
                    return
                time.sleep(0.5)
            if self._alive(epoch):
                self._set(status="error", error="Cloudflare did not hand out a URL in time. Check your connection.")
        except TunnelCancelled:
            return
        except Exception as exc:
            if not self._alive(epoch):
                return
            self.rings.tunnel.add(f"Tunnel failed: {exc}")
            self._set(status="error", error=str(exc))

    def stop(self) -> dict[str, Any]:
        with self.lock:
            self.epoch += 1
            proc = self.proc
            self.proc = None
        if proc is not None:
            self._set(status="stopping")
            terminate(proc)
        self._set(status="idle", url=None, api_url=None, pid=None, connected_at=None, download=None)
        self.rings.tunnel.add("Tunnel stopped.")
        return self.snapshot()

    # -- internals -----------------------------------------------------------
    def _install(self, epoch: int) -> str:
        system = platform.system().lower()
        machine = platform.machine().lower()
        asset = ASSETS.get((system, machine))
        if not asset:
            raise RuntimeError(f"No cloudflared build is known for {system}/{machine}.")
        name = "cloudflared.exe" if os.name == "nt" else "cloudflared"
        target = self.settings.data_dir / "bin" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        url = f"https://github.com/cloudflare/cloudflared/releases/latest/download/{asset}"
        temp = target.with_suffix(target.suffix + ".part")
        self.rings.tunnel.add(f"Downloading {asset} ...")
        request = urllib.request.Request(url, headers={"User-Agent": "StudioLLM/0.1"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response, temp.open("wb") as handle:
                total = int(response.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    if not self._alive(epoch):
                        raise TunnelCancelled()
                    chunk = response.read(1024 * 256)
                    if not chunk:
                        break
                    handle.write(chunk)
                    done += len(chunk)
                    self._set(download={"done": done, "total": total})
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
        if not self._alive(epoch):
            temp.unlink(missing_ok=True)
            raise TunnelCancelled()
        temp.replace(target)
        if asset.endswith(".tgz"):
            with tarfile.open(target, "r:gz") as bundle:
                bundle.extractall(target.parent)
            target.unlink(missing_ok=True)
            extracted = target.parent / "cloudflared"
            if not extracted.is_file():
                raise RuntimeError("The cloudflared archive did not contain a binary.")
            extracted.chmod(extracted.stat().st_mode | stat.S_IEXEC)
            target = extracted
        else:
            target.chmod(target.stat().st_mode | stat.S_IEXEC)
        self._set(download=None)
        self.rings.tunnel.add(f"cloudflared is ready at {target}")
        return str(target)

    def _read_logs(self, proc, epoch: int) -> None:
        stream = proc.stdout
        if stream is None:
            return
        try:
            while True:
                line = stream.readline()
                if not line:
                    break
                for part in str(line).replace("\r", "\n").split("\n"):
                    if not part.strip():
                        continue
                    self.rings.tunnel.add(part)
                    if not self._alive(epoch):
                        continue
                    match = URL_RE.search(part)
                    if match:
                        url = match.group(0)
                        with self.lock:
                            if self.epoch == epoch and self.state.get("url") != url:
                                self.state["url"] = url
                                self.state["api_url"] = url + "/v1"
                                self.state["status"] = "connecting"
                        self.rings.tunnel.add(f"Public URL: {url}")
                    if "Registered tunnel connection" in part and self._alive(epoch):
                        self._set(status="connected", connected_at=time.time())
        except Exception:
            pass
        finally:
            if self._alive(epoch) and self.proc is proc:
                status = self.state.get("status")
                if status in ("connecting", "connected"):
                    self._set(
                        status="error",
                        error="cloudflared stopped unexpectedly. Start the tunnel again.",
                        pid=None,
                    )
                    self.rings.tunnel.add("cloudflared exited unexpectedly.")
