"""Read the machine: GPUs, RAM, disk. No dependencies beyond nvidia-smi."""

from __future__ import annotations

import ctypes
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

_CC_BY_NAME = {
    "t4": 7.5,
    "v100": 7.0,
    "p100": 6.0,
    "p40": 6.1,
    "a100": 8.0,
    "a10": 8.6,
    "a10g": 8.6,
    "l4": 8.9,
    "l40": 8.9,
    "rtx 3090": 8.6,
    "rtx 4090": 8.9,
    "h100": 9.0,
    "h200": 9.0,
    "b200": 10.0,
}


def _run(command: list[str], timeout: float = 8.0) -> str:
    result = subprocess.run(command, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout or "").strip())
    return result.stdout


def _guess_cc(name: str) -> float | None:
    low = name.lower()
    for needle, cc in _CC_BY_NAME.items():
        if needle in low:
            return cc
    return None


def gpus() -> list[dict[str, Any]]:
    exe = shutil.which("nvidia-smi")
    if not exe:
        return []
    rows: list[dict[str, Any]] = []
    try:
        text = _run([exe, "--query-gpu=index,name,memory.total,memory.used,driver_version,compute_cap",
                     "--format=csv,noheader,nounits"])
    except Exception:
        try:
            text = _run([exe, "--query-gpu=index,name,memory.total,memory.used,driver_version",
                         "--format=csv,noheader,nounits"])
        except Exception:
            return []
    for line in text.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5:
            continue
        try:
            name = parts[1]
            total = float(parts[2])
            used = float(parts[3])
            cc = float(parts[5]) if len(parts) > 5 and parts[5] else (_guess_cc(name) or 0.0)
            rows.append({
                "index": int(parts[0]),
                "name": name,
                "vram_total_gb": round(total / 1024.0, 1),
                "vram_used_gb": round(used / 1024.0, 1),
                "driver": parts[4],
                "compute_cap": cc or None,
            })
        except ValueError:
            continue
    return rows


def _ram_gb() -> tuple[float, float]:
    try:
        import psutil  # type: ignore
        mem = psutil.virtual_memory()
        return round(mem.total / 1e9, 1), round(mem.available / 1e9, 1)
    except Exception:
        pass
    try:
        info: dict[str, int] = {}
        for line in Path("/proc/meminfo").read_text().splitlines():
            key, _, rest = line.partition(":")
            if rest:
                info[key] = int(rest.strip().split()[0])
        total = info.get("MemTotal", 0) * 1024 / 1e9
        available = info.get("MemAvailable", 0) * 1024 / 1e9
        return round(total, 1), round(available, 1)
    except Exception:
        pass
    if os.name == "nt":
        try:
            class MemoryStatus(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            status = MemoryStatus()
            status.dwLength = ctypes.sizeof(MemoryStatus)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
            return round(status.ullTotalPhys / 1e9, 1), round(status.ullAvailPhys / 1e9, 1)
        except Exception:
            pass
    return 0.0, 0.0


def probe(models_dir: Path) -> dict[str, Any]:
    cards = gpus()
    total_vram = round(sum(c["vram_total_gb"] for c in cards), 1)
    caps = [c["compute_cap"] for c in cards if c.get("compute_cap")]
    ram_total, ram_free = _ram_gb()
    try:
        usage = shutil.disk_usage(str(models_dir if Path(models_dir).exists() else Path(models_dir).parent))
        disk_free = round(usage.free / 1e9, 1)
        disk_total = round(usage.total / 1e9, 1)
    except Exception:
        disk_free, disk_total = 0.0, 0.0
    return {
        "gpus": cards,
        "gpu_count": len(cards),
        "vram_total_gb": total_vram,
        "max_compute_cap": max(caps) if caps else None,
        "min_compute_cap": min(caps) if caps else None,
        "is_t4": any("t4" in c["name"].lower() for c in cards),
        "ram_total_gb": ram_total,
        "ram_free_gb": ram_free,
        "disk_free_gb": disk_free,
        "disk_total_gb": disk_total,
        "platform": os.name,
        "cpu_count": os.cpu_count() or 0,
    }


def fit(entry: dict[str, Any], run: dict[str, Any], hw: dict[str, Any]) -> dict[str, Any]:
    size = float(entry.get("size_gb") or 0)
    if size <= 0:
        return {"level": "unknown", "message": "Size is unknown until the repo is inspected."}
    cards = hw.get("gpu_count") or 0
    vram = float(hw.get("vram_total_gb") or 0)
    util = float(run.get("gpu_memory_utilization") or 0.9)
    usable = vram * util
    offload = float(run.get("cpu_offload_gb") or 0)
    weights = size * 1.03
    gpu_need = max(0.0, weights - offload)
    variant = entry.get("variant") or {}
    min_cc = float(variant.get("min_cc") or 0)
    max_cc = hw.get("max_compute_cap") or 0
    supported = bool(cards) and (not min_cc or max_cc >= min_cc)
    if not cards:
        return {"level": "unknown", "supported": False, "usable_gb": 0, "gpu_need_gb": round(gpu_need, 1),
                "message": "No NVIDIA GPU detected."}
    if not supported:
        return {
            "level": "unsupported",
            "supported": False,
            "usable_gb": round(usable, 1),
            "gpu_need_gb": round(gpu_need, 1),
            "message": f"This build wants compute capability {min_cc:g}; this machine has {max_cc:g}.",
        }
    if gpu_need <= usable * 0.80:
        level, message = "fits", f"Fits: {gpu_need:.1f} GB of {usable:.1f} GB usable VRAM."
    elif gpu_need <= usable:
        level, message = "tight", f"Tight: {gpu_need:.1f} GB of {usable:.1f} GB usable; keep context small."
    else:
        needed = gpu_need - usable
        level = "no"
        message = f"Needs about {needed:.0f} GB more. Raise CPU offload to {offload + needed:.0f} GB or pick a smaller build."
        if offload > 0:
            message += f" (Offloading {offload:.0f} GB now.)"
    return {
        "level": level,
        "supported": True,
        "usable_gb": round(usable, 1),
        "gpu_need_gb": round(gpu_need, 1),
        "offload_gb": offload,
        "message": message,
    }
