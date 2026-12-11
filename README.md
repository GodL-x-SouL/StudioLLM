# StudioLLM

A small control room for vLLM: pick a model, download it, load it on the GPUs, and talk to it — from a browser. The same server exposes an OpenAI-compatible API at `/v1`, so a Cloudflare quick tunnel gives you **one public URL** for both the UI and your coding agents.

Built for a Kaggle notebook with **2× NVIDIA T4 (16 GB each)**. Also runs locally in demo mode on Windows/macOS/Linux without a GPU.

```
https://<random>.trycloudflare.com/        -> StudioLLM UI
https://<random>.trycloudflare.com/v1/...  -> OpenAI-compatible API
```

## What it does

- **Models** — a small shelf with two model families and several ready-to-serve builds each. Downloads run in a background worker with live progress, speed and ETA. You can cancel a download, delete weights and add any Hugging Face repo.
- **Engine** — launches `vllm.entrypoints.openai.api_server` as a supervised child process, health-checks it, captures logs, and keeps the process tree under control. Per-model launch settings (context length, tensor parallel, GPU utilization, CPU offload, extra args).
- **Chat** — streaming chat with reasoning chunks, markdown/code rendering, conversation history in the browser, stop/regenerate, sampling controls and a system prompt.
- **API & tunnel** — starts `cloudflared` (downloading it automatically), parses the quick-tunnel URL, and proxies `/v1/*` to the local vLLM backend. Copy-paste snippets for the OpenAI SDK, curl and OpenCode.
- **Logs** — live engine, tunnel and studio logs with cursors, so the browser only receives new lines.
- **Settings** — model/HF paths, HF token, vLLM interpreter, backend port, key policy, tunnel auto-start.

## Local demo (no GPU)

Windows:

```bat
start-windows.bat
```

or manually:

```bat
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe -m studio --demo --open
```

Linux/macOS:

```bash
./start.sh --demo
```

The demo engine simulates streaming replies, so the whole UI, the `/v1` proxy, the tunnel and the API snippets can be tested without vLLM installed. The studio prints the local UI URL, API URL and access key.

## Kaggle with 2×T4

1. Upload this folder as a **Kaggle dataset** (for example `studiolm-code`). Keep the `studio/`, `web/` and `requirements.txt` layout.
2. Create a notebook with **GPU T4 ×2** enabled and attach the dataset.
3. Open `vllm_studio_kaggle.ipynb` and run the cells:
   - installs the studio dependencies and (if needed) vLLM,
   - copies the code from `/kaggle/input/studiolm-code` to `/kaggle/working/StudioLLM`,
   - points weights at `/kaggle/tmp/models` (weights do not count against the 20 GB working quota),
   - launches StudioLLM with `--tunnel` and prints the UI URL, `/v1` base and access key.
4. Open the printed tunnel URL, go to **Models**, download a build, then **Load model**.
5. Point your agent at `https://<tunnel>/v1` with the printed access key.

Kaggle recycles `/kaggle/tmp` between sessions; weights have to be downloaded again. Keep the code in `/kaggle/working` (or re-copy it each session).

## Local Linux GPU

Install vLLM and the studio into the same environment:

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/pip install vllm
.venv/bin/python -m studio --tunnel
```

If vLLM lives in a different environment, leave the studio in its own venv and set **Settings → Python for vLLM** (or `STUDIO_PYTHON`) to that interpreter. The Engine page's **Check environment** button reports which interpreter and vLLM version the studio will actually use.

## Models

The shelf ships with:

| Model | Builds | Realistic on 2×T4? |
| --- | --- | --- |
| **Qwen 4 35B A3B** | AWQ W4A16 (~42 GB), W4A16 + FP8 PLE (~46 GB), official FP8 (~68 GB), BF16 (~123 GB) | The 4-bit build still exceeds 32 GB, so the preset starts with `--cpu-offload-gb 16`. Expect slow loads and a modest context. |
| **Inkling 2 Mini** | W4A16 compressed-tensors (~17 GB), GPTQ g128 (~17 GB), AWQ (~17 GB), official NVFP4/MXFP8 (~20 GB) | The 4-bit builds fit both T4s with room for KV cache. This is the smoother path. |

Naming note: the request mentioned “Inkling 4 Mini”; the released model is **Inkling 2 Mini** (`thinkingmachines/Inkling-2-Mini`). The UI and catalog use the real name.

T4 facts baked into the defaults:

- `float16` only — no bfloat16.
- FP8 and NVFP4 are not supported; use AWQ / GPTQ / compressed-tensors 4-bit builds.
- Tensor parallel size 2.
- Qwen 4 has a large per-layer n-gram table (~20.5B parameters), which is why even 4-bit weights are ~42 GB. Use CPU offload or a machine with more VRAM.
- Qwen 4 and Inkling tool/reasoning parsers require a recent vLLM (0.35+/0.36 nightly). If `--tool-call-parser qwen4` or `--reasoning-parser inkling` is rejected, update vLLM or remove those flags in **Extra vLLM arguments**.

The model sizes are approximate; the downloader asks Hugging Face for exact file sizes when it can and falls back to the catalog estimate.

## API

Same origin as the UI:

```bash
curl https://<tunnel>/v1/chat/completions \
  -H "Authorization: Bearer sk-studio-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"inkling-2-mini","messages":[{"role":"user","content":"hi"}],"stream":true}'
```

```python
from openai import OpenAI

client = OpenAI(base_url="https://<tunnel>/v1", api_key="sk-studio-...")
stream = client.chat.completions.create(
    model="inkling-2-mini",
    messages=[{"role": "user", "content": "Ship a tiny FastAPI app."}],
    stream=True,
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="")
```

Model ids are the ids shown in the UI (`qwen4-35b-a3b`, `inkling-2-mini`, or a custom id). `/v1/models` is proxied straight from vLLM.

Authentication:

- Tunnel requests always need the access key.
- Localhost requests are open by default. Turn on **Require the key on localhost** in Settings if you want strict mode.
- Accepted headers: `Authorization: Bearer <key>`, `X-Studio-Key: <key>`, `X-Api-Key: <key>`, or `?key=<key>`.
- `https://<tunnel>/?key=<key>` unlocks the UI directly; the key is stored in the browser and removed from the address bar.
- Keys are generated on first start and shown in the API page/notebook output. Regenerating locks out every existing client.

Any OpenAI-compatible client works: point its base URL at `https://<tunnel>/v1`, use the studio key as the API key, and use the model id shown in the UI. The proxy forwards tools, vision content, streaming and the rest of the OpenAI request body unchanged. The API page includes a ready-to-paste OpenCode config; DeepSeek Harness and other agents use the same three values.

## Architecture

```
studio/
  __main__.py        CLI entry point, uvicorn
  api.py             FastAPI app: UI, /api, tunnel, /v1 streaming proxy
  config.py          settings.json, paths, access key
  catalog.py         model shelf, variants, per-model run settings
  downloads.py       background download worker supervision
  download_worker.py huggingface_hub snapshot download (child process)
  engine.py          vLLM subprocess, command builder, health, log reader
  tunnel.py          cloudflared install/start/URL parsing
  hardware.py        nvidia-smi probe and fit warnings
  logs.py            in-memory log rings with cursors
  demo.py            simulated OpenAI backend
web/
  index.html         shell
  styles.css         design system
  js/util.js         state, fetch/auth, markdown, modals, lock
  js/chat.js         conversations and SSE streaming
  js/views-engine.js models + engine pages
  js/views-api.js    API/tunnel, settings, logs
  js/main.js         boot, navigation, polling, dispatch
```

Why this shape:

- vLLM runs as a separate process, so a crash or OOM does not take the studio down.
- Downloads run in a separate Python process, so cancel kills exactly that worker.
- `/v1` is proxied rather than embedded, which keeps one tunnel/origin and lets the studio refuse requests with a clean OpenAI-style error when no model is loaded.
- The frontend is vanilla JS served as static files — no Node build step on Kaggle.

## Configuration

Settings live in the data directory:

- Kaggle: `/kaggle/working/studiolm-data`
- Local: `./data` next to the Python package
- Override with `--data-dir` or `STUDIO_DATA_DIR`

Useful environment variables:

| Variable | Meaning |
| --- | --- |
| `STUDIO_DATA_DIR` | settings, logs, cloudflared binary |
| `STUDIO_MODELS_DIR` | model weights |
| `STUDIO_PYTHON` | interpreter used for vLLM/download worker |
| `HF_TOKEN` / Settings | gated Hugging Face repos |
| `STUDIO_HOST`, `STUDIO_PORT` | bind address/port |

CLI:

```text
python -m studio [--host H] [--port P] [--data-dir D] [--models-dir D]
                 [--demo] [--tunnel] [--open | --no-open]
```

## Troubleshooting

- **`vLLM did not become healthy`** — open Logs → Engine. The usual causes are no GPU, an unsupported dtype/quant, OOM, or a model that needs a newer vLLM.
- **Port already in use** — change the backend port in Settings; the studio port is separate.
- **Tunnel error** — check Logs → Tunnel. cloudflared is downloaded on first use; corporate networks/firewalls can block it.
- **Locked out after regenerating the key** — the new key is shown on the notebook/machine console output, or in `data/settings.json` (`access_key`).
- **Download “succeeds” but load fails** — some repos need `config.json` plus tokenizer files that were filtered out. The downloader keeps all JSON/tokenizer/safetensors files; only docs, images and unrelated model formats are skipped.
- **Qwen 4 is very slow** — CPU offload moves weights over PCIe every token. Lower `max_model_len`, lower `max_num_seqs`, or use the Inkling build for interactive work.

## Known limits

- The Qwen 4 4-bit build does not fit in 32 GB of VRAM; the presets warn and use CPU offload. Treat it as a “may work, slowly” option on Kaggle.
- Quick tunnels are temporary and rate-limited; for a stable endpoint, put a named Cloudflare tunnel or your own reverse proxy in front of the studio.
- Chat history is stored in the browser (`localStorage`), not on the server.
- vLLM moves quickly. Parser flags and quantization support depend on the installed version; the Engine page shows the exact command so failures are easy to diagnose.
