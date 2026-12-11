"""Runs inside a child process so a download can be cancelled cleanly."""

from __future__ import annotations

import json
import os
import sys
import time

IGNORE = [
    "*.md", "*.png", "*.jpg", "*.jpeg", "*.gif", "*.webp", "*.mp4", "*.webm",
    "*.pdf", "*.gguf", "*.onnx", "*.tflite", "*.mlx", "*.ckpt",
    "*.ot", "*.h5", "*.msgpack", "*.pth",
]

MARKER = ".studiolm-complete.json"


def main() -> int:
    if len(sys.argv) < 4:
        print("usage: download_worker REPO DEST HF_HOME", flush=True)
        return 2
    repo, dest, hf_home = sys.argv[1], sys.argv[2], sys.argv[3]
    os.environ["HF_HOME"] = hf_home
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "0")
    os.makedirs(dest, exist_ok=True)
    try:
        from huggingface_hub import snapshot_download
    except Exception as exc:  # pragma: no cover - environment problem
        print(f"huggingface_hub is not installed: {exc}", flush=True)
        return 3
    token = os.environ.get("HF_TOKEN") or None
    print(f"Downloading {repo} -> {dest}", flush=True)
    try:
        path = snapshot_download(
            repo_id=repo,
            local_dir=dest,
            max_workers=8,
            token=token,
            ignore_patterns=IGNORE,
        )
    except Exception as exc:
        print(f"Download failed: {exc}", flush=True)
        return 1
    try:
        with open(os.path.join(dest, MARKER), "w", encoding="utf-8") as handle:
            json.dump({"repo": repo, "path": str(path), "completed_at": time.time()}, handle)
    except Exception:
        pass
    print(json.dumps({"ok": True, "path": str(path)}), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
