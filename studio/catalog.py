"""The model shelf.

Two models ship with the studio. Each has one or more Hugging Face variants so
the same card can point at a small 4-bit build for two T4s or at the official
checkpoint when more VRAM becomes available. A user can add any repo by id.
"""

from __future__ import annotations

import copy
import json
import os
import re
import threading
from pathlib import Path
from typing import Any

from .config import _write_json

BUILTINS: list[dict[str, Any]] = [
    {
        "id": "qwen4-35b-a3b",
        "name": "Qwen 4 35B A3B",
        "org": "Alibaba Qwen",
        "tagline": "Sparse multimodal MoE built for long agent runs.",
        "description": (
            "35B total parameters with about 3.8B active per token (plus a 20.5B "
            "per-layer n-gram table), native text/image/video input and a 1M-token "
            "window. Strong at tool use, long coding sessions and structured work. "
            "On two T4s use the 4-bit build and let vLLM offload part of the weights "
            "to CPU RAM."
        ),
        "params": "35B total / 3.8B active",
        "context_label": "1M native",
        "context_tokens": 1048576,
        "vision": True,
        "license": "Apache-2.0",
        "color": "#c6a56b",
        "tool_parser": "qwen4",
        "reasoning_parser": "qwen4",
        "trust_remote_code": True,
        "preset": {
            "tensor_parallel_size": 2,
            "dtype": "float16",
            "max_model_len": 8192,
            "gpu_memory_utilization": 0.92,
            "max_num_seqs": 6,
            "cpu_offload_gb": 16,
            "enforce_eager": True,
            "enable_prefix_caching": True,
            "language_model_only": True,
            "extra_args": "",
        },
        "variants": [
            {
                "id": "awq-t4",
                "label": "AWQ 4-bit - DenseW4",
                "repo": "Ar4ikov/Qwen4-35B-A3B-AWQ-INT4-W4A16-ASYM-DenseW4",
                "size_gb": 42.2,
                "quant": "AWQ W4A16",
                "min_cc": 7.5,
                "note": "Smallest ready-to-serve vLLM build. About 14-16 GB has to sit in CPU RAM on 2xT4.",
            },
            {
                "id": "awq-fp8ple",
                "label": "AWQ 4-bit + FP8 n-gram table",
                "repo": "Tech2wild/Qwen4-35B-A3B-W4A16-FP8PLE",
                "size_gb": 45.7,
                "quant": "W4A16 / FP8 PLE",
                "min_cc": 8.0,
                "note": "Keeps the n-gram table in FP8. A little larger, needs Ampere or newer.",
            },
            {
                "id": "fp8",
                "label": "Official FP8",
                "repo": "Qwen/Qwen4-35B-A3B-FP8",
                "size_gb": 68.3,
                "quant": "FP8",
                "min_cc": 8.9,
                "note": "The recipe checkpoint. Comfortable on H100/H200, not on 16 GB T4s.",
            },
            {
                "id": "bf16",
                "label": "Official BF16",
                "repo": "Qwen/Qwen4-35B-A3B",
                "size_gb": 123.4,
                "quant": "BF16",
                "min_cc": 8.0,
                "note": "Full-precision reference weights for large-memory machines.",
            },
        ],
        "default_variant": "awq-t4",
    },
    {
        "id": "inkling-2-mini",
        "name": "Inkling 2 Mini",
        "org": "Thinking Machines",
        "tagline": "Looped 26B MoE that punches above its weight on agentic coding.",
        "description": (
            "A 26.4B MoE (5.4B effective active parameters) whose middle layers run "
            "three times per token. Natively multimodal, up to a 1M-token window, "
            "and tuned for long-horizon coding and tool use. The 4-bit vLLM build "
            "fits both T4s with room for a useful KV cache."
        ),
        "params": "26.4B total / 5.4B active",
        "context_label": "1M native",
        "context_tokens": 1048576,
        "vision": True,
        "license": "Apache-2.0",
        "color": "#d8d2c8",
        "tool_parser": "inkling",
        "reasoning_parser": "inkling",
        "trust_remote_code": True,
        "preset": {
            "tensor_parallel_size": 2,
            "dtype": "float16",
            "max_model_len": 16384,
            "gpu_memory_utilization": 0.90,
            "max_num_seqs": 8,
            "cpu_offload_gb": 0,
            "enforce_eager": False,
            "enable_prefix_caching": True,
            "language_model_only": False,
            "extra_args": "",
        },
        "variants": [
            {
                "id": "w4a16-t4",
                "label": "W4A16 compressed-tensors",
                "repo": "Tech2wild/Inkling-2-Mini-W4A16",
                "size_gb": 17.1,
                "quant": "W4A16",
                "min_cc": 7.5,
                "note": "The recommended two-T4 build: fits in 32 GB with a 16K-32K KV cache.",
            },
            {
                "id": "gptq-t4",
                "label": "GPTQ 4-bit g128",
                "repo": "Pentium95/Inkling-2-Mini-W4A16-g128-gptq",
                "size_gb": 17.2,
                "quant": "GPTQ W4A16",
                "min_cc": 7.5,
                "note": "Alternative 4-bit build if the compressed-tensors one misbehaves.",
            },
            {
                "id": "awq-t4",
                "label": "AWQ 4-bit asymmetric",
                "repo": "Ar4ikov/Inkling-2-Mini-AWQ-W4A16-ASYM-INT4",
                "size_gb": 17.3,
                "quant": "AWQ W4A16",
                "min_cc": 7.5,
                "note": "Community AWQ build.",
            },
            {
                "id": "official",
                "label": "Official NVFP4 / MXFP8",
                "repo": "thinkingmachines/Inkling-2-Mini",
                "size_gb": 20.2,
                "quant": "NVFP4 + MXFP8",
                "min_cc": 8.9,
                "note": "Native checkpoint. Needs Blackwell-class FP4 support, so not on T4.",
            },
        ],
        "default_variant": "w4a16-t4",
    },
]


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")
    return slug[:60] or "model"


def variant_dir(models_dir: Path, model_id: str, variant_id: str) -> Path:
    return Path(models_dir) / model_id / variant_id


def dir_has_weights(path: Path) -> bool:
    """True only when a loadable checkpoint looks complete.

    Some downloaded shards can exist after a cancelled run, so an index file is
    checked against the shards it references and in-progress files are treated
    as fatal.
    """
    path = Path(path)
    if not (path / "config.json").is_file():
        return False
    weights = False
    incomplete = False
    for root, _dirs, files in os.walk(path):
        for name in files:
            lower = name.lower()
            if lower.endswith((".incomplete", ".part")):
                incomplete = True
            elif lower.endswith((".safetensors", ".bin", ".gguf", ".pth")):
                weights = True
    if not weights or incomplete:
        return False
    for index_name in ("model.safetensors.index.json", "pytorch_model.bin.index.json"):
        index = path / index_name
        if not index.is_file():
            continue
        try:
            data = json.loads(index.read_text(encoding="utf-8"))
            shards = set((data.get("weight_map") or {}).values())
            if shards and not all((path / shard).is_file() for shard in shards):
                return False
        except Exception:
            pass
    return True


def dir_bytes(path: Path) -> int:
    total = 0
    if not Path(path).is_dir():
        return 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total


class Catalog:
    def __init__(self, path: Path, models_dir: Path):
        self.path = Path(path)
        self.models_dir = Path(models_dir)
        self._lock = threading.RLock()
        self.state = {"custom": [], "runs": {}, "variants": {}}
        self._load()

    def _load(self) -> None:
        if self.path.exists():
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    for key in self.state:
                        if key in raw:
                            self.state[key] = raw[key]
            except Exception:
                pass

    def _save(self) -> None:
        _write_json(self.path, self.state)

    # -- reading -------------------------------------------------------------
    def entries(self) -> list[dict[str, Any]]:
        with self._lock:
            items = copy.deepcopy(BUILTINS) + copy.deepcopy(self.state.get("custom", []))
            for entry in items:
                entry["builtin"] = entry.get("id") in {b["id"] for b in BUILTINS}
                chosen = self.state.get("variants", {}).get(entry["id"])
                ids = {v["id"] for v in entry.get("variants", [])}
                entry["selected_variant"] = chosen if chosen in ids else entry.get("default_variant")
                preset = copy.deepcopy(entry.get("preset", {}))
                override = self.state.get("runs", {}).get(entry["id"], {})
                entry["preset"] = preset
                entry["run"] = {**preset, **override}
                entry["variant"] = self.variant_of(entry)
                entry["path"] = str(self.model_path(entry))
                entry["downloaded"] = dir_has_weights(Path(entry["path"]))
                entry["disk_bytes"] = dir_bytes(Path(entry["path"]))
                entry["size_gb"] = float(entry["variant"].get("size_gb") or 0)
                entry["repo"] = entry["variant"].get("repo", "")
            return items

    def get(self, model_id: str) -> dict[str, Any] | None:
        for entry in self.entries():
            if entry["id"] == model_id:
                return entry
        return None

    def variant_of(self, entry: dict[str, Any]) -> dict[str, Any]:
        variants = entry.get("variants") or []
        chosen = entry.get("selected_variant") or entry.get("default_variant")
        for variant in variants:
            if variant.get("id") == chosen:
                return variant
        return variants[0] if variants else {"id": "main", "repo": entry.get("repo", ""), "size_gb": entry.get("size_gb", 0)}

    def model_path(self, entry: dict[str, Any]) -> Path:
        return variant_dir(self.models_dir, entry["id"], entry["variant"]["id"])

    # -- writing -------------------------------------------------------------
    def set_variant(self, model_id: str, variant_id: str) -> None:
        with self._lock:
            entry = self.get(model_id)
            if not entry:
                raise KeyError(model_id)
            if variant_id not in {v["id"] for v in entry.get("variants", [])}:
                raise ValueError("Unknown variant")
            self.state.setdefault("variants", {})[model_id] = variant_id
            self._save()

    def set_run(self, model_id: str, run: dict[str, Any]) -> None:
        with self._lock:
            entry = self.get(model_id)
            if not entry:
                raise KeyError(model_id)
            clean: dict[str, Any] = {}
            for key in (
                "tensor_parallel_size", "dtype", "max_model_len", "gpu_memory_utilization",
                "max_num_seqs", "cpu_offload_gb", "enforce_eager", "enable_prefix_caching",
                "language_model_only", "trust_remote_code", "extra_args",
            ):
                if key in run:
                    clean[key] = run[key]
            self.state.setdefault("runs", {})[model_id] = clean
            self._save()

    def add_custom(self, body: dict[str, Any]) -> dict[str, Any]:
        name = str(body.get("name") or "").strip()
        repo = str(body.get("repo") or "").strip()
        if not name:
            raise ValueError("Give the model a name.")
        if not re.match(r"^[\w.-]+/[\w.-]+$", repo):
            raise ValueError("Use a Hugging Face repo id such as org/model-name.")
        model_id = slugify(body.get("id") or name)
        with self._lock:
            if any(e["id"] == model_id for e in self.entries()):
                raise ValueError("A model with that id already exists.")
            entry = {
                "id": model_id,
                "name": name,
                "org": repo.split("/")[0],
                "tagline": str(body.get("tagline") or "Custom model").strip(),
                "description": str(body.get("description") or "").strip(),
                "params": str(body.get("params") or "").strip(),
                "context_label": f"{int(body.get('context_tokens') or 32768):,} tokens",
                "context_tokens": int(body.get("context_tokens") or 32768),
                "vision": bool(body.get("vision")),
                "license": str(body.get("license") or "").strip(),
                "color": str(body.get("color") or "#c6a56b"),
                "tool_parser": str(body.get("tool_parser") or "").strip(),
                "reasoning_parser": str(body.get("reasoning_parser") or "").strip(),
                "trust_remote_code": bool(body.get("trust_remote_code", False)),
                "preset": {
                    "tensor_parallel_size": int(body.get("tensor_parallel_size") or 2),
                    "dtype": str(body.get("dtype") or "float16"),
                    "max_model_len": int(body.get("max_model_len") or 8192),
                    "gpu_memory_utilization": float(body.get("gpu_memory_utilization") or 0.9),
                    "max_num_seqs": int(body.get("max_num_seqs") or 8),
                    "cpu_offload_gb": float(body.get("cpu_offload_gb") or 0),
                    "enforce_eager": bool(body.get("enforce_eager", True)),
                    "enable_prefix_caching": True,
                    "language_model_only": bool(body.get("language_model_only", False)),
                    "extra_args": "",
                },
                "variants": [{
                    "id": "main",
                    "label": "Hugging Face checkpoint",
                    "repo": repo,
                    "size_gb": float(body.get("size_gb") or 0),
                    "quant": str(body.get("quant") or "").strip(),
                    "min_cc": float(body.get("min_cc") or 7.0),
                    "note": "",
                }],
                "default_variant": "main",
            }
            self.state.setdefault("custom", []).append(entry)
            self._save()
            return entry

    def remove_custom(self, model_id: str) -> Path:
        with self._lock:
            custom = self.state.get("custom", [])
            match = next((e for e in custom if e["id"] == model_id), None)
            if not match:
                raise ValueError("Only custom models can be removed from the shelf.")
            self.state["custom"] = [e for e in custom if e["id"] != model_id]
            self.state.get("runs", {}).pop(model_id, None)
            self.state.get("variants", {}).pop(model_id, None)
            self._save()
            return self.models_dir / model_id

    def delete_files(self, model_id: str) -> Path:
        entry = self.get(model_id)
        if not entry:
            raise KeyError(model_id)
        path = self.models_dir / model_id
        return path
