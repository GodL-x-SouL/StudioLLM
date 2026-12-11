"""A tiny simulated OpenAI backend so the UI, tunnel and API can be tested
without a GPU. It is only reachable when the studio is started with --demo or
when the user explicitly loads the demo engine from the Models page.
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any, AsyncIterator


def _last_user(messages: list[dict[str, Any]]) -> str:
    for message in reversed(messages or []):
        if message.get("role") == "user":
            content = message.get("content")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                return " ".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
    return ""


def _reply(prompt: str, model: str) -> str:
    short = prompt.strip().replace("\n", " ")
    if len(short) > 160:
        short = short[:157] + "..."
    return (
        "The StudioLLM demo engine is live. This is a simulated reply, so no GPU is being used.\n\n"
        f"You sent: *{short or 'an empty message'}*\n\n"
        "What is already wired up:\n\n"
        "- the web UI is served at `/`\n"
        "- the OpenAI API is served at `/v1` on the same origin\n"
        "- streaming chat completions, usage and reasoning chunks\n"
        "- the Cloudflare tunnel and the model controls\n\n"
        "```python\n"
        "from openai import OpenAI\n\n"
        f"client = OpenAI(base_url=\"https://YOUR-TUNNEL.trycloudflare.com/v1\", api_key=\"sk-studio-...\")\n"
        f"print(client.chat.completions.create(model=\"{model}\", messages=[{{\"role\": \"user\", \"content\": \"hi\"}}]).choices[0].message.content)\n"
        "```\n\n"
        "Load a real model from the Models page once the studio is running on the GPU machine."
    )


def demo_models(model: str) -> dict[str, Any]:
    return {
        "object": "list",
        "data": [{
            "id": model,
            "object": "model",
            "created": int(time.time()),
            "owned_by": "studiolm-demo",
        }],
    }


async def stream_chat(payload: dict[str, Any], model: str) -> AsyncIterator[bytes]:
    prompt = _last_user(payload.get("messages") or [])
    text = _reply(prompt, model)
    thinking = (
        "The request reached StudioLLM's own /v1 proxy, which would forward it to vLLM. "
        "In demo mode I answer locally so every part of the interface can be checked."
    )
    created = int(time.time())
    request_id = f"chatcmpl-demo-{created}"

    def frame(delta: dict[str, Any], finish: str | None = None) -> bytes:
        body = {
            "id": request_id,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }
        return f"data: {json.dumps(body)}\n\n".encode()

    yield frame({"role": "assistant", "content": ""})
    for index in range(0, len(thinking), 12):
        yield frame({"reasoning_content": thinking[index:index + 12]})
        await asyncio.sleep(0.012)
    for index in range(0, len(text), 10):
        yield frame({"content": text[index:index + 10]})
        await asyncio.sleep(0.012)
    yield frame({}, "stop")
    usage = {
        "id": request_id,
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [],
        "usage": {
            "prompt_tokens": max(1, len(prompt) // 4),
            "completion_tokens": max(1, len(text) // 4),
            "total_tokens": max(2, (len(prompt) + len(text)) // 4),
        },
    }
    yield f"data: {json.dumps(usage)}\n\n".encode()
    yield b"data: [DONE]\n\n"


def chat(payload: dict[str, Any], model: str) -> dict[str, Any]:
    prompt = _last_user(payload.get("messages") or [])
    text = _reply(prompt, model)
    now = int(time.time())
    return {
        "id": f"chatcmpl-demo-{now}",
        "object": "chat.completion",
        "created": now,
        "model": model,
        "choices": [{
            "index": 0,
            "message": {
                "role": "assistant",
                "content": text,
                "reasoning_content": "Demo mode: no model was loaded.",
            },
            "finish_reason": "stop",
        }],
        "usage": {
            "prompt_tokens": max(1, len(prompt) // 4),
            "completion_tokens": max(1, len(text) // 4),
            "total_tokens": max(2, (len(prompt) + len(text)) // 4),
        },
    }
