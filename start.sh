#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d ".venv" ]; then
  python3 -m venv .venv
  .venv/bin/python -m pip install --quiet --upgrade pip
fi

if ! .venv/bin/python -c "import fastapi, uvicorn, httpx, huggingface_hub" >/dev/null 2>&1; then
  .venv/bin/python -m pip install --quiet -r requirements.txt
fi

exec .venv/bin/python -m studio "$@"
