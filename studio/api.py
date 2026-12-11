"""HTTP surface: UI, control API, Cloudflare tunnel and the /v1 proxy."""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import APP_NAME, __version__, demo as demo_engine, hardware
from .catalog import Catalog, dir_bytes, dir_has_weights
from .config import Settings
from .downloads import Downloads
from .engine import Engine
from .logs import Rings
from .procutil import python_ok, vllm_version
from .tunnel import Tunnel

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
LOOPBACK = {"127.0.0.1", "::1", "localhost", "testclient"}

OPENAI_AUTH_ERROR = {
    "error": {
        "message": "Invalid API key. Use the key shown in StudioLLM's API page.",
        "type": "invalid_request_error",
        "code": "invalid_api_key",
    }
}
OPENAI_DOWN = {
    "error": {
        "message": "No model is ready. Open StudioLLM, load a model, then retry.",
        "type": "service_unavailable",
        "code": "engine_not_ready",
    }
}
OPENAI_BAD_JSON = {
    "error": {
        "message": "The request body must be a JSON object.",
        "type": "invalid_request_error",
        "code": "invalid_json",
    }
}


def _remote(request: Request) -> bool:
    for header in ("cf-connecting-ip", "cf-ray", "x-forwarded-for", "x-real-ip"):
        if request.headers.get(header):
            return True
    host = request.client.host if request.client else ""
    return host not in LOOPBACK


def _supplied_key(request: Request) -> str:
    header = request.headers.get("x-studio-key")
    if header:
        return header
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    alt = request.headers.get("x-api-key")
    if alt:
        return alt.strip()
    return (request.query_params.get("key") or "").strip()


def _authorized(request: Request) -> bool:
    key = request.app.state.ctx.settings.access_key
    if not key:
        return True
    require_local = bool(request.app.state.ctx.settings.values.get("require_key_local"))
    if not _remote(request) and not require_local:
        return True
    supplied = _supplied_key(request).encode("utf-8", "ignore")
    return hmac.compare_digest(supplied, key.encode("utf-8"))


class Ctx:
    def __init__(self, settings: Settings, demo: bool):
        self.settings = settings
        self.demo = demo
        self.rings = Rings()
        self.catalog = Catalog(settings.catalog_path, settings.models_dir)
        self.downloads = Downloads(settings)
        self.engine = Engine(settings, self.rings, demo=demo)
        self.tunnel = Tunnel(settings, self.rings, 0)
        self.started_at = time.time()
        self.stats_lock = __import__("threading").RLock()
        self.stats = {"requests": 0, "active": 0, "errors": 0, "recent": []}
        self.hw_cache: tuple[float, dict[str, Any]] | None = None
        self.env_cache: tuple[float, dict[str, Any]] | None = None
        self.server_port = 8080

    def set_server_port(self, port: int) -> None:
        self.server_port = int(port)
        self.tunnel.origin_port = int(port)

    def hardware(self, refresh: bool = False) -> dict[str, Any]:
        now = time.time()
        if not refresh and self.hw_cache and now - self.hw_cache[0] < 3.0:
            return self.hw_cache[1]
        data = hardware.probe(self.settings.models_dir)
        self.hw_cache = (now, data)
        return data

    def count(self, path: str, status: int, seconds: float, model: str | None, error: bool = False) -> None:
        with self.stats_lock:
            self.stats["requests"] += 1
            if error:
                self.stats["errors"] += 1
            self.stats["recent"].append({
                "at": round(time.time(), 1),
                "path": path,
                "status": status,
                "ms": int(seconds * 1000),
                "model": model,
            })
            del self.stats["recent"][:-30]


def _model_view(ctx: Ctx, entry: dict[str, Any], hw: dict[str, Any]) -> dict[str, Any]:
    run = ctx.engine.config(entry)
    entry = dict(entry)
    entry["run"] = run
    entry["fit"] = hardware.fit(entry, run, hw)
    entry["download"] = ctx.downloads.status(entry["id"])
    entry["downloaded"] = bool(entry.get("downloaded")) or entry["download"].get("state") == "complete"
    entry["command_preview"] = ctx.engine.command_preview(entry)
    variant = entry.get("variant") or {}
    max_cc = hw.get("max_compute_cap")
    min_cc = float(variant.get("min_cc") or 0)
    entry["compat"] = {
        "ok": bool(max_cc and (not min_cc or max_cc >= min_cc)),
        "min_cc": min_cc or None,
        "max_cc": max_cc,
    }
    return entry


def create_app(settings: Settings, demo: bool = False, tunnel_auto: bool = False, server_port: int = 8080) -> FastAPI:
    ctx = Ctx(settings, demo)
    ctx.set_server_port(server_port)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        ctx.rings.server.add(f"{APP_NAME} {__version__} started on port {ctx.server_port}")
        if demo:
            entries = ctx.catalog.entries()
            if entries:
                ctx.engine.start(entries[0], {}, demo=True)
        if tunnel_auto or settings.get().get("tunnel", {}).get("auto_start"):
            import threading
            threading.Timer(1.5, ctx.tunnel.start).start()
        yield
        ctx.engine.stop(quiet=True)
        ctx.tunnel.stop()

    app = FastAPI(title=APP_NAME, version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None)
    app.state.ctx = ctx

    async def json_body(request: Request, *, optional: bool = False) -> dict[str, Any]:
        raw = await request.body()
        if not raw:
            if optional:
                return {}
            raise json.JSONDecodeError("Expecting value", "", 0)
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise json.JSONDecodeError("Expected a JSON object", raw.decode("utf-8", "replace")[:40], 0)
        return data

    @app.exception_handler(json.JSONDecodeError)
    async def bad_json(request: Request, _exc: json.JSONDecodeError):
        if request.url.path == "/v1" or request.url.path.startswith("/v1/"):
            return JSONResponse(OPENAI_BAD_JSON, status_code=400)
        return JSONResponse({"error": "The request body must be a JSON object."}, status_code=400)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["*"],
        max_age=86400,
    )

    @app.middleware("http")
    async def guard(request: Request, call_next):
        path = request.url.path
        started = time.time()
        if request.method == "OPTIONS":
            return await call_next(request)
        if path.startswith("/api/") and path != "/api/health":
            if not _authorized(request):
                return JSONResponse(
                    {"error": "Locked. Enter the StudioLLM access key.", "code": "studio_locked"},
                    status_code=401,
                    headers={"X-Studio-Auth": "required"},
                )
        if path == "/v1" or path.startswith("/v1/"):
            key = ctx.settings.access_key
            if key and (_remote(request) or ctx.settings.values.get("require_key_local")) and not _authorized(request):
                return JSONResponse(OPENAI_AUTH_ERROR, status_code=401)
        response = await call_next(request)
        if path.startswith("/api/") and path != "/api/state" and path != "/api/logs":
            ctx.rings.server.add(f"{request.method} {path} -> {response.status_code} ({int((time.time()-started)*1000)} ms)")
        if path == "/" or path.endswith(".html") or path.endswith(".js") or path.endswith(".css"):
            response.headers["Cache-Control"] = "no-store"
        return response

    # ------------------------------------------------------------------ UI --
    if WEB_DIR.is_dir():
        app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")

    @app.get("/")
    def index():
        return FileResponse(WEB_DIR / "index.html")

    @app.get("/favicon.svg")
    def favicon():
        return FileResponse(WEB_DIR / "favicon.svg")

    # -------------------------------------------------------------- health --
    @app.get("/api/health")
    def health():
        return {"ok": True, "app": APP_NAME, "version": __version__, "key_set": bool(settings.access_key)}

    # --------------------------------------------------------------- state --
    @app.get("/api/state")
    def state(request: Request, refresh: int = 0):
        hw = ctx.hardware(refresh=bool(refresh))
        entries = [_model_view(ctx, entry, hw) for entry in ctx.catalog.entries()]
        engine_state = ctx.engine.snapshot()
        tunnel_state = ctx.tunnel.snapshot()
        pub = ctx.settings.get()
        base = tunnel_state.get("url") or f"http://127.0.0.1:{ctx.server_port}"
        with ctx.stats_lock:
            recent = list(reversed(ctx.stats["recent"]))
            totals = {
                "requests": ctx.stats["requests"],
                "active": ctx.stats["active"],
                "errors": ctx.stats["errors"],
            }
        return {
            "app": {
                "name": APP_NAME,
                "version": __version__,
                "data_dir": str(ctx.settings.data_dir),
                "models_dir": str(ctx.settings.models_dir),
                "hf_home": str(ctx.settings.hf_home),
                "platform": os.name,
                "python": ctx.settings.server_python(),
                "demo": demo,
                "local": not _remote(request),
                "key_set": bool(pub.get("access_key")),
                "key_hint": (pub.get("access_key") or "")[-6:] if pub.get("access_key") else None,
                "uptime": int(time.time() - ctx.started_at),
                "base_url": base,
                "v1_url": base.rstrip("/") + "/v1",
            },
            "settings": pub,
            "hardware": hw,
            "models": entries,
            "engine": engine_state,
            "tunnel": tunnel_state,
            "downloads": ctx.downloads.snapshot(),
            "stats": {**totals, "recent": recent},
        }

    # --------------------------------------------------------------- logs ---
    @app.get("/api/logs")
    def logs(source: str = "engine", since: int = 0, limit: int = 600):
        return ctx.rings.get(source).since(since, limit)

    # ----------------------------------------------------------- settings ---
    @app.post("/api/settings")
    async def patch_settings(request: Request):
        body = await json_body(request)
        patch: dict[str, Any] = {}
        if "theme" in body and body["theme"] in ("dark", "light"):
            patch["theme"] = body["theme"]
        if "require_key_local" in body:
            patch["require_key_local"] = bool(body["require_key_local"])
        if "hf_token" in body:
            patch["hf_token"] = str(body["hf_token"] or "").strip()
        for key in ("models_dir", "hf_home"):
            if key in body:
                patch[key] = str(body[key] or "").strip()
        if isinstance(body.get("tunnel"), dict):
            patch["tunnel"] = {"auto_start": bool(body["tunnel"].get("auto_start"))}
        if isinstance(body.get("engine"), dict):
            try:
                patch["engine"] = _clean_engine(body["engine"])
            except ValueError as exc:
                return JSONResponse({"error": str(exc)}, status_code=400)
        ctx.settings.patch(patch)
        ctx.catalog = Catalog(ctx.settings.catalog_path, ctx.settings.models_dir)
        ctx.hw_cache = None
        ctx.rings.server.add("Settings saved.")
        return {"ok": True, "settings": ctx.settings.get()}

    @app.post("/api/access-key")
    async def new_key(request: Request):
        body = await json_body(request, optional=True)
        if not body.get("regenerate"):
            return JSONResponse({"error": "Nothing to do."}, status_code=400)
        key = ctx.settings.regenerate_key()
        ctx.rings.server.add("Access key regenerated.")
        return {"ok": True, "access_key": key}

    # -------------------------------------------------------------- models --
    @app.get("/api/models")
    def models():
        hw = ctx.hardware()
        return {"models": [_model_view(ctx, entry, hw) for entry in ctx.catalog.entries()]}

    @app.post("/api/models/custom")
    async def add_custom(request: Request):
        body = await json_body(request)
        try:
            entry = ctx.catalog.add_custom(body)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        ctx.rings.server.add(f"Added custom model {entry['name']}")
        return {"ok": True, "model": ctx.catalog.get(entry["id"])}

    @app.post("/api/models/{model_id}/variant")
    async def pick_variant(model_id: str, request: Request):
        body = await json_body(request)
        try:
            ctx.catalog.set_variant(model_id, str(body.get("variant") or ""))
        except KeyError:
            return JSONResponse({"error": "Unknown model."}, status_code=404)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        entry = ctx.catalog.get(model_id)
        return {"ok": True, "model": _model_view(ctx, entry, ctx.hardware())}

    @app.post("/api/models/{model_id}/run")
    async def save_run(model_id: str, request: Request):
        body = await json_body(request)
        try:
            ctx.catalog.set_run(model_id, body.get("run") if isinstance(body.get("run"), dict) else body)
        except KeyError:
            return JSONResponse({"error": "Unknown model."}, status_code=404)
        entry = ctx.catalog.get(model_id)
        return {"ok": True, "model": _model_view(ctx, entry, ctx.hardware())}

    @app.post("/api/models/{model_id}/download")
    async def download(model_id: str, request: Request):
        body = await json_body(request, optional=True)
        entry = ctx.catalog.get(model_id)
        if not entry:
            return JSONResponse({"error": "Unknown model."}, status_code=404)
        variant = str(body.get("variant") or entry["variant"]["id"])
        try:
            if variant != entry["variant"]["id"]:
                ctx.catalog.set_variant(model_id, variant)
                entry = ctx.catalog.get(model_id)
            ctx.downloads.start(entry, variant)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        ctx.rings.server.add(f"Download started: {entry['name']} ({variant})")
        return {"ok": True, "download": ctx.downloads.status(model_id)}

    @app.post("/api/models/{model_id}/cancel")
    def cancel_download(model_id: str):
        return {"ok": True, "download": ctx.downloads.cancel(model_id)}

    @app.delete("/api/models/{model_id}")
    def remove_model(model_id: str, files: int = 0, remove: int = 0):
        entry = ctx.catalog.get(model_id)
        if not entry:
            return JSONResponse({"error": "Unknown model."}, status_code=404)
        if ctx.engine.snapshot().get("model") == model_id:
            ctx.engine.stop(quiet=True)
        if files:
            ctx.downloads.cancel(model_id)
            target = ctx.settings.models_dir / model_id
            if target.exists():
                shutil.rmtree(target, ignore_errors=True)
            ctx.rings.server.add(f"Deleted files for {entry['name']}.")
        if remove:
            try:
                ctx.catalog.remove_custom(model_id)
            except ValueError as exc:
                return JSONResponse({"error": str(exc)}, status_code=400)
        return {"ok": True}

    # -------------------------------------------------------------- engine --
    @app.post("/api/engine/start")
    async def engine_start(request: Request):
        body = await json_body(request)
        entry = ctx.catalog.get(str(body.get("model") or ""))
        if not entry:
            return JSONResponse({"error": "Pick a model first."}, status_code=400)
        if body.get("save_run") and isinstance(body.get("run"), dict):
            ctx.catalog.set_run(entry["id"], body["run"])
            entry = ctx.catalog.get(entry["id"])
        try:
            snapshot = ctx.engine.start(entry, ctx.engine.config(entry), demo=bool(body.get("demo")))
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        return {"ok": True, "engine": snapshot}

    @app.post("/api/engine/stop")
    def engine_stop():
        return {"ok": True, "engine": ctx.engine.stop()}

    @app.get("/api/engine/preview")
    def engine_preview(model: str):
        entry = ctx.catalog.get(model)
        if not entry:
            return JSONResponse({"error": "Unknown model."}, status_code=404)
        return {"command": ctx.engine.command_preview(entry)}

    @app.get("/api/engine/check")
    def engine_check(refresh: int = 0):
        now = time.time()
        if not refresh and ctx.env_cache and now - ctx.env_cache[0] < 60:
            return ctx.env_cache[1]
        python = ctx.settings.server_python()
        data = {
            "python": python,
            "python_info": python_ok(python),
            "vllm": vllm_version(python),
            "checked_at": time.time(),
        }
        ctx.env_cache = (now, data)
        return data

    # -------------------------------------------------------------- tunnel --
    @app.post("/api/tunnel/start")
    def tunnel_start():
        return {"ok": True, "tunnel": ctx.tunnel.start()}

    @app.post("/api/tunnel/stop")
    def tunnel_stop():
        return {"ok": True, "tunnel": ctx.tunnel.stop()}

    # ---------------------------------------------------------------- /v1 ---
    def demo_model() -> str:
        snap = ctx.engine.snapshot()
        if snap.get("model"):
            return str(snap["model"])
        entries = ctx.catalog.entries()
        return entries[0]["id"] if entries else "qwen4-35b-a3b"

    async def handle_demo(path: str, request: Request) -> Any:
        model = demo_model()
        if path == "models":
            return JSONResponse(demo_engine.demo_models(model))
        if path in ("chat/completions", "completions"):
            body = await json_body(request)
            if path == "completions":
                body = {"messages": [{"role": "user", "content": str(body.get("prompt") or "")}]}
            if body.get("stream"):
                return StreamingResponse(
                    demo_engine.stream_chat(body, model),
                    media_type="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
                )
            return JSONResponse(demo_engine.chat(body, model))
        return JSONResponse({"error": {"message": f"Demo mode does not implement /v1/{path}.", "type": "not_found"}}, status_code=404)

    async def counted_demo(path: str, request: Request) -> Any:
        started = time.time()
        model = demo_model()
        response = await handle_demo(path, request)
        status = int(getattr(response, "status_code", 200) or 200)
        ctx.count(f"/v1/{path}", status, time.time() - started, model, error=status >= 400)
        return response

    async def proxy(path: str, request: Request) -> Any:
        snap = ctx.engine.snapshot()
        if demo and (not snap.get("model")):
            return await counted_demo(path, request)
        if snap.get("status") != "ready":
            return JSONResponse(OPENAI_DOWN, status_code=503)
        if snap.get("demo"):
            return await counted_demo(path, request)
        port = int(snap.get("port") or 8000)
        query = request.url.query
        url = f"http://127.0.0.1:{port}/v1/{path}" + (f"?{query}" if query else "")
        headers = {
            key: value for key, value in request.headers.items()
            if key.lower() not in (
                "host", "content-length", "connection", "accept-encoding",
                "authorization", "x-studio-key", "x-api-key",
            )
        }
        headers["accept-encoding"] = "identity"
        body = await request.body()
        model = None
        if body:
            try:
                parsed = json.loads(body)
                if isinstance(parsed, dict):
                    model = parsed.get("model")
            except Exception:
                pass
        started = time.time()
        client = httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=None, write=120.0, pool=None))
        try:
            upstream = await client.send(
                client.build_request(request.method, url, headers=headers, content=body),
                stream=True,
            )
        except Exception as exc:
            await client.aclose()
            ctx.count(f"/v1/{path}", 503, time.time() - started, model, error=True)
            return JSONResponse({
                "error": {
                    "message": f"StudioLLM could not reach vLLM: {exc}",
                    "type": "service_unavailable",
                    "code": "engine_unreachable",
                }
            }, status_code=503)

        status = upstream.status_code
        response_headers = {
            key: value for key, value in upstream.headers.items()
            if key.lower() not in ("content-length", "transfer-encoding", "connection", "content-encoding")
        }
        if "text/event-stream" in str(response_headers.get("content-type", "")).lower():
            response_headers["Cache-Control"] = "no-cache"
            response_headers["X-Accel-Buffering"] = "no"
        with ctx.stats_lock:
            ctx.stats["active"] += 1

        async def stream():
            try:
                async for chunk in upstream.aiter_raw():
                    yield chunk
            finally:
                with ctx.stats_lock:
                    ctx.stats["active"] = max(0, ctx.stats["active"] - 1)
                ctx.count(f"/v1/{path}", status, time.time() - started, model, error=status >= 400)
                await upstream.aclose()
                await client.aclose()

        return StreamingResponse(stream(), status_code=status, headers=response_headers)

    @app.api_route("/v1", methods=["GET", "POST", "OPTIONS"])
    async def v1_root(request: Request):
        return await proxy("", request)

    @app.api_route("/v1/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    async def v1(path: str, request: Request):
        return await proxy(path, request)

    return app


def _clean_engine(body: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}

    def num(key: str, lo: float, hi: float, cast=float):
        if key in body and body[key] not in (None, ""):
            try:
                value = cast(body[key])
            except (TypeError, ValueError):
                raise ValueError(f"{key} must be a number.")
            if not lo <= value <= hi:
                raise ValueError(f"{key} must be between {lo:g} and {hi:g}.")
            out[key] = value

    num("backend_port", 1024, 65535, int)
    num("tensor_parallel_size", 1, 16, int)
    num("max_model_len", 256, 1048576, int)
    num("gpu_memory_utilization", 0.1, 0.99)
    num("max_num_seqs", 1, 512, int)
    num("cpu_offload_gb", 0, 512)
    if "dtype" in body and body["dtype"] in ("float16", "bfloat16", "float32"):
        out["dtype"] = body["dtype"]
    for key in ("enable_prefix_caching", "trust_remote_code", "enforce_eager"):
        if key in body:
            out[key] = bool(body[key])
    if "extra_args" in body:
        out["extra_args"] = str(body["extra_args"] or "")[:2000]
    if "python" in body:
        out["python"] = str(body["python"] or "").strip()
    return out


def configure_logging(ring: Rings) -> None:
    class Handler(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            try:
                ring.server.add(self.format(record))
            except Exception:
                pass

    handler = Handler()
    handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    root = logging.getLogger("uvicorn.error")
    root.addHandler(handler)
