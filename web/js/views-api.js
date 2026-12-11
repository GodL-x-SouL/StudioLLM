/* StudioLLM - API/tunnel, settings and logs pages. */
(function () {
  "use strict";

  const App = window.Studio;
  const state = App.state;
  const { $, esc, toast, apiFetch, clock, duration, ago } = App;

  const SNIPPET_TABS = [
    ["python", "OpenAI SDK"],
    ["curl", "curl"],
    ["opencode", "OpenCode"],
  ];

  function tunnelClass(status) {
    if (status === "connected") return "live";
    if (status === "installing" || status === "starting" || status === "connecting") return "warn";
    if (status === "error") return "err";
    return "";
  }

  function snippets(base, key, model) {
    const python =
      "from openai import OpenAI\n\n" +
      'client = OpenAI(\n    base_url="' + base + '/v1",\n    api_key="' + key + '",\n)\n\n' +
      'stream = client.chat.completions.create(\n    model="' + model + '",\n' +
      '    messages=[{"role": "user", "content": "Ship a tiny FastAPI app."}],\n' +
      "    stream=True,\n)\n\n" +
      "for chunk in stream:\n" +
      "    delta = chunk.choices[0].delta.content\n" +
      '    if delta:\n        print(delta, end="", flush=True)\n';

    const curl =
      "curl " + base + "/v1/chat/completions \\\n" +
      '  -H "Authorization: Bearer ' + key + '" \\\n' +
      '  -H "Content-Type: application/json" \\\n' +
      "  -d '{\n" +
      '    "model": "' + model + '",\n' +
      '    "messages": [{"role": "user", "content": "hi"}],\n' +
      '    "stream": true\n' +
      "  }'\n";

    const opencode =
      "{\n" +
      '  "$schema": "https://opencode.ai/config.json",\n' +
      '  "provider": {\n' +
      '    "studiolm": {\n' +
      '      "npm": "@ai-sdk/openai-compatible",\n' +
      '      "name": "StudioLLM",\n' +
      '      "options": {\n' +
      '        "baseURL": "' + base + '/v1",\n' +
      '        "apiKey": "' + key + '"\n' +
      "      },\n" +
      '      "models": {\n' +
      '        "' + model + '": { "name": "' + model + '" }\n' +
      "      }\n" +
      "    }\n" +
      "  },\n" +
      '  "model": "studiolm/' + model + '"\n' +
      "}\n";

    return { python, curl, opencode };
  }

  function apiSig(data) {
    const d = data || state.data || {};
    const t = d.tunnel || {};
    const e = d.engine || {};
    const a = d.app || {};
    const s = d.settings || {};
    return JSON.stringify({
      tunnel: [t.status, t.url, t.error, (t.download && t.download.done) || 0, (t.download && t.download.total) || 0],
      engine: [e.status, e.model, e.model_name, e.port, e.demo],
      app: [a.base_url, a.v1_url],
      key: s.access_key,
    });
  }
  App.apiSig = apiSig;

  function renderApi() {
    const host = $("#view-api");
    const data = state.data;
    if (!host || !data) return;
    const tunnel = data.tunnel || {};
    const base = (data.app.base_url || "").replace(/\/$/, "");
    const isTunnel = Boolean(tunnel.url);
    const isConnected = tunnel.status === "connected";
    const key = (data.settings && data.settings.access_key) || "";
    const model = (data.engine && data.engine.model) || (data.models[0] && data.models[0].id) || "model";
    const snippetsSet = snippets(base, key || "sk-studio-...", model);
    state.apiSnippets = snippetsSet;

    const masked = key ? key.slice(0, 10) + "•".repeat(Math.max(6, key.length - 16)) + key.slice(-6) : "no key";
    const status = tunnel.status || "idle";
    const active = ["installing", "starting", "connecting", "connected"].includes(status);
    const recent = (data.stats && data.stats.recent) || [];

    const tunnelNote =
      status === "connected"
        ? "Quick tunnels are temporary. This hostname changes when cloudflared restarts, and DNS can take a few seconds to resolve."
        : status === "error"
        ? tunnel.error || "Tunnel failed. Check the tunnel log."
        : status === "installing"
        ? "Downloading cloudflared for this machine…"
        : status === "connecting"
        ? "Waiting for Cloudflare to register the connection…"
        : status === "starting"
        ? "Launching cloudflared…"
        : "Start a quick tunnel to get one public hostname for the UI and the API.";

    const dl = tunnel.download;
    const dlBar = dl && dl.total
      ? '<div class="progress" style="margin-top:8px"><i style="width:' + Math.round((dl.done / dl.total) * 100) + '%"></i></div>'
      : "";

    const tab = state.apiTab || "python";
    const tabsHtml = SNIPPET_TABS.map(
      (t) => '<button class="tab' + (tab === t[0] ? " active" : "") + '" data-action="api-tab" data-tab="' + t[0] + '">' + t[1] + "</button>"
    ).join("");

    host.innerHTML =
      '<div class="page-head"><div><h2>API &amp; tunnel</h2><p>The UI at <code class="mono">/</code> and the OpenAI API at <code class="mono">/v1</code> share one origin, so agents and the browser use the same hostname.</p></div>' +
      '<div class="head-actions">' +
      (isConnected ? '<a class="btn ghost" href="' + esc(tunnel.url) + '" target="_blank" rel="noreferrer">Open public UI</a>' : "") +
      "</div></div>" +
      '<div class="grid2">' +
      '<div class="stack">' +
      '<div class="card tunnel-card">' +
      '<div class="tunnel-top"><div class="state-orb ' + tunnelClass(status) + '">' +
      '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg></div>' +
      "<div><h3>Cloudflare quick tunnel</h3><p>" + esc(tunnelNote) + "</p></div>" +
      '<div style="margin-left:auto">' +
      (active
        ? '<button class="btn danger small" data-action="tunnel-stop">Stop tunnel</button>'
        : '<button class="btn primary small" data-action="tunnel-start">Start tunnel</button>') +
      "</div></div>" + dlBar +
      '<div class="endpoint"><span class="small muted nowrap">UI</span><code class="' + (isTunnel ? "" : "empty-url") + '">' + esc(tunnel.url || "not running") + "</code>" +
      (isTunnel ? '<button class="icon-btn small" data-action="copy" data-copy="' + esc(tunnel.url) + '" title="Copy URL"><svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11"/><path d="M5 15V5h10"/></svg></button>' : "") +
      "</div>" +
      '<div class="endpoint"><span class="small muted nowrap">API</span><code class="' + (isTunnel ? "" : "empty-url") + '">' + esc(tunnel.api_url || data.app.v1_url) + "</code>" +
      '<button class="icon-btn small" data-action="copy" data-copy="' + esc(tunnel.api_url || data.app.v1_url) + '" title="Copy API base"><svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11"/><path d="M5 15V5h10"/></svg></button>' +
      "</div>" +
      '<div class="kv"><div class="kv-row"><span>Local origin</span><b class="mono">' + esc(tunnel.origin || "") + "</b></div>" +
      '<div class="kv-row"><span>Tunnel uptime</span><b>' + esc(tunnel.connected_at ? ago(tunnel.connected_at) : "—") + "</b></div>" +
      '<div class="kv-row"><span>cloudflared</span><b class="mono">' + esc(tunnel.binary || (tunnel.installed ? "installed" : "will download on first start")) + "</b></div></div>" +
      "</div>" +
      '<div class="card pad"><div class="row" style="justify-content:space-between"><div><h3 class="card-title">Access key</h3><p class="card-sub">The tunnel needs this key. Localhost does not, unless you turn on strict mode.</p></div>' +
      '<span class="badge ' + (key ? "green" : "red") + '">' + (key ? "set" : "missing") + "</span></div>" +
      '<div class="key-box" style="margin-top:14px"><code>' + esc(state.revealKey ? key : masked) + "</code>" +
      '<button class="btn ghost small" data-action="key-reveal">' + (state.revealKey ? "Hide" : "Reveal") + "</button>" +
      '<button class="btn ghost small" data-action="copy" data-copy="' + esc(key) + '">Copy</button></div>' +
      '<div class="row" style="margin-top:10px"><span class="small muted">Send it as <code class="mono">Authorization: Bearer …</code>, <code class="mono">X-Studio-Key</code> or <code class="mono">?key=</code>.</span>' +
      '<button class="btn ghost small" data-action="key-regen" style="margin-left:auto;color:var(--red)">Regenerate</button></div></div>' +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Recent API calls</h3><p class="card-sub">Requests proxied through the studio.</p></div>' +
      '<div style="margin-left:auto" class="row"><span class="badge">' + esc((data.stats && data.stats.requests) || 0) + " total</span>" +
      '<span class="badge green">' + esc((data.stats && data.stats.active) || 0) + " active</span>" +
      (data.stats && data.stats.errors ? '<span class="badge red">' + esc(data.stats.errors) + " errors</span>" : "") +
      "</div></div><div class=\"card-body\">" +
      (recent.length
        ? recent
            .slice(0, 14)
            .map(
              (r) =>
                '<div class="request-row"><span class="muted">' + esc(clock(r.at)) + '</span><span class="path">' + esc(r.path) + '</span><span class="' + (r.status < 400 ? "ok" : "bad") + '">' + esc(r.status) + '</span><span class="ms muted">' + esc(r.ms) + " ms</span></div>"
            )
            .join("")
        : '<p class="muted small" style="margin:0">No API traffic yet.</p>') +
      "</div></div>" +
      "</div>" +
      '<div class="stack">' +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Connect a client</h3><p class="card-sub">Base URL, key and model id for the current engine.</p></div></div>' +
      '<div class="card-body"><div class="tabs" style="margin-bottom:12px">' + tabsHtml + "</div>" +
      '<div class="snippet"><button class="btn ghost small copy-btn" data-action="copy-snippet">Copy</button><pre>' + esc(snippetsSet[tab] || "") + "</pre></div>" +
      '<p class="small muted" style="margin:12px 0 0">The API is OpenAI-compatible: <code class="mono">/v1/models</code>, <code class="mono">/v1/chat/completions</code>, <code class="mono">/v1/completions</code>, embeddings and tool calling as supported by the loaded vLLM build.</p>' +
      "</div></div>" +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Agent checklist</h3><p class="card-sub">What most harnesses need.</p></div></div><div class="card-body">' +
      '<div class="kv">' +
      '<div class="kv-row"><span>Base URL</span><b class="mono">' + esc(base) + "/v1</b></div>" +
      '<div class="kv-row"><span>Model id</span><b class="mono">' + esc(model) + "</b></div>" +
      '<div class="kv-row"><span>Streaming</span><b>SSE, keep-alives passed through</b></div>' +
      '<div class="kv-row"><span>Concurrency</span><b>continuous batching in vLLM</b></div>' +
      '<div class="kv-row"><span>Same origin</span><b>UI and API share the tunnel</b></div>' +
      "</div>" +
      '<p class="small muted" style="margin:14px 0 0">Long agent runs need a larger <code class="mono">--max-model-len</code> and enough KV cache. Raise max concurrent sequences on the Engine page.</p>' +
      "</div></div>" +
      "</div></div>";
    if (App.refreshSelects) App.refreshSelects(host);
    state.apiSig = apiSig(data);
  }
  App.renderApi = renderApi;

  /* -------------------------------------------------------------- settings */
  function renderSettings() {
    const host = $("#view-settings");
    const data = state.data;
    if (!host || !data) return;
    const settings = data.settings || {};
    const engine = settings.engine || {};
    host.innerHTML =
      '<div class="page-head"><div><h2>Settings</h2><p>Where weights live, which interpreter runs vLLM and how the studio is reached.</p></div>' +
      '<div class="head-actions"><button class="btn primary" data-action="settings-save">Save settings</button></div></div>' +
      '<div class="settings-grid">' +
      '<div class="stack">' +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Storage</h3><p class="card-sub">Absolute paths, or relative to the data directory.</p></div></div>' +
      '<div class="card-body"><form class="stack" id="settings-form">' +
      '<label class="field"><span>Models directory</span><input id="set-models-dir" value="' + esc(settings.models_dir || "") + '" placeholder="' + esc(data.app.models_dir) + '"><small>On Kaggle, point this at <code class="mono">/kaggle/tmp/models</code> so weights do not eat the working quota.</small></label>' +
      '<label class="field"><span>Hugging Face cache</span><input id="set-hf-home" value="' + esc(settings.hf_home || "") + '" placeholder="' + esc(data.app.hf_home || data.app.models_dir) + '"><small>Set <code class="mono">HF_HOME</code> next to the weights when disk is tight.</small></label>' +
      '<label class="field"><span>Hugging Face token <em>optional</em></span><input id="set-hf-token" type="password" value="' + esc(settings.hf_token || "") + '" placeholder="hf_..."><small>Only needed for gated repos. It is stored in this data directory.</small></label>' +
      "</form></div></div>" +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Engine defaults</h3><p class="card-sub">The per-model launch settings live on the Engine page.</p></div></div>' +
      '<div class="card-body"><form class="stack">' +
      '<label class="field"><span>Python for vLLM</span><input id="set-python" value="' + esc(engine.python || "") + '" placeholder="' + esc(data.app.python) + '"><small>Leave empty to use the studio interpreter. On Kaggle that is usually correct.</small></label>' +
      '<label class="field"><span>Backend port</span><input id="set-port" type="number" min="1024" max="65535" value="' + esc(engine.backend_port || 8000) + '"><small>vLLM binds this on 127.0.0.1. The studio port is separate.</small></label>' +
      "</form></div></div>" +
      '<div class="card danger-zone"><div class="card-head"><div><h3 class="card-title">Access</h3><p class="card-sub">The tunnel always requires the key. This switch covers localhost too.</p></div></div>' +
      '<div class="card-body"><label class="switch"><div><strong>Require the key on localhost</strong><small>Stricter, but the browser will ask for the key each time storage is cleared.</small></div><input type="checkbox" id="set-require-local"' + (settings.require_key_local ? " checked" : "") + "></label>" +
      '<label class="switch"><div><strong>Start the tunnel with the studio</strong><small>Convenient for notebooks. The URL is printed on the API page.</small></div><input type="checkbox" id="set-tunnel-auto"' + (settings.tunnel && settings.tunnel.auto_start ? " checked" : "") + "></label>" +
      '<div class="row" style="margin-top:12px"><button class="btn ghost small" data-action="key-regen">Regenerate access key</button>' +
      '<span class="small muted">Everyone using the old key loses access.</span></div></div></div>' +
      "</div>" +
      '<div class="stack">' +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">This install</h3><p class="card-sub">Read-only facts about the running studio.</p></div></div>' +
      '<div class="card-body"><div class="kv">' +
      '<div class="kv-row"><span>Version</span><b>' + esc(data.app.name + " " + data.app.version) + "</b></div>" +
      '<div class="kv-row"><span>Platform</span><b>' + esc(data.app.platform === "nt" ? "Windows" : "Linux / macOS") + "</b></div>" +
      '<div class="kv-row"><span>Data directory</span><b class="mono">' + esc(data.app.data_dir) + "</b></div>" +
      '<div class="kv-row"><span>Studio port</span><b>' + esc(new URL(data.app.base_url || "http://127.0.0.1").port || "80") + "</b></div>" +
      '<div class="kv-row"><span>Uptime</span><b>' + esc(duration(data.app.uptime)) + "</b></div>" +
      '<div class="kv-row"><span>Demo mode</span><b>' + esc(data.app.demo ? "on" : "off") + "</b></div>" +
      "</div></div></div>" +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Two T4 notes</h3><p class="card-sub">Why the default launch settings look the way they do.</p></div></div><div class="card-body">' +
      '<div class="kv">' +
      '<div class="kv-row"><span>Dtype</span><b>float16 only (no bfloat16 on T4)</b></div>' +
      '<div class="kv-row"><span>Quantization</span><b>AWQ / GPTQ / compressed-tensors</b></div>' +
      '<div class="kv-row"><span>FP8 / NVFP4</span><b>Not supported by T4</b></div>' +
      '<div class="kv-row"><span>Qwen4 4-bit</span><b>About 42 GB — use CPU offload</b></div>' +
      '<div class="kv-row"><span>Inkling 4-bit</span><b>About 17 GB — fits both cards</b></div>' +
      "</div></div></div>" +
      "</div></div>";
    if (App.refreshSelects) App.refreshSelects(host);
  }
  App.renderSettings = renderSettings;

  App.actions["settings-save"] = async function () {
    const body = {
      models_dir: $("#set-models-dir") ? $("#set-models-dir").value.trim() : "",
      hf_home: $("#set-hf-home") ? $("#set-hf-home").value.trim() : "",
      hf_token: $("#set-hf-token") ? $("#set-hf-token").value.trim() : "",
      require_key_local: $("#set-require-local") ? $("#set-require-local").checked : false,
      tunnel: { auto_start: $("#set-tunnel-auto") ? $("#set-tunnel-auto").checked : false },
      engine: {
        python: $("#set-python") ? $("#set-python").value.trim() : "",
        backend_port: $("#set-port") ? Number($("#set-port").value) || 8000 : 8000,
      },
    };
    try {
      await apiFetch("/api/settings", { method: "POST", body: JSON.stringify(body) });
      toast("Settings saved.", "ok");
      await App.refresh(true);
      renderSettings();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.actions["key-reveal"] = function () {
    state.revealKey = !state.revealKey;
    renderApi();
  };

  App.actions["key-regen"] = async function () {
    const ok = await App.confirmDialog(
      "Regenerate the access key?",
      "Every agent, tunnel client and browser using the old key will be locked out immediately.",
      "Regenerate"
    );
    if (!ok) return;
    try {
      const result = await apiFetch("/api/access-key", {
        method: "POST",
        body: JSON.stringify({ regenerate: true }),
      });
      if (result && result.access_key) {
        state.key = result.access_key;
        localStorage.setItem(App.LS.key, state.key);
      }
      toast("New key generated.", "ok");
      await App.refresh(true);
      if (state.view === "api") renderApi();
      if (state.view === "settings") renderSettings();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.actions["api-tab"] = function (el) {
    state.apiTab = el.dataset.tab || "python";
    renderApi();
  };

  App.actions["tunnel-start"] = function () {
    App.startTunnel();
  };

  App.actions["tunnel-stop"] = function () {
    App.stopTunnel();
  };

  App.actions["copy-snippet"] = function () {
    const text = state.apiSnippets && state.apiSnippets[state.apiTab || "python"];
    if (text) App.copyText(text);
  };

  App.actions.copy = function (el) {
    App.copyText(el.dataset.copy || "");
  };

  /* ------------------------------------------------------------------ logs */
  function logTabs() {
    const tabs = ["engine", "tunnel", "server", "download"];
    return tabs
      .map(
        (name) =>
          '<button class="tab' + (state.logs.source === name ? " active" : "") + '" data-action="logs-source" data-source="' + name + '">' +
          name[0].toUpperCase() +
          name.slice(1) +
          "</button>"
      )
      .join("");
  }

  function renderLogs() {
    const host = $("#view-logs");
    if (!host) return;
    host.innerHTML =
      '<div class="page-head"><div><h2>Logs</h2><p>Live output from vLLM, cloudflared and the studio itself. Nothing is written to the chat.</p></div>' +
      '<div class="head-actions"><button class="btn ghost" data-action="logs-refresh">Refresh</button></div></div>' +
      '<div class="card"><div class="card-head" style="align-items:center"><div class="tabs">' + logTabs() + "</div>" +
      '<div style="margin-left:auto" class="row"><label class="switch" style="padding:0;border:0;gap:8px"><div><small>Auto-scroll</small></div><input type="checkbox" id="log-auto"' + (state.logs.auto ? " checked" : "") + "></label>" +
      '<button class="btn ghost small" data-action="logs-clear">Clear view</button></div></div>' +
      '<div class="card-body"><div class="log-view" id="log-view"></div></div></div>';
    const auto = $("#log-auto");
    if (auto) {
      auto.addEventListener("change", () => {
        state.logs.auto = auto.checked;
      });
    }
    state.logs.cursors[state.logs.source] = 0;
    pullLogs();
  }
  App.renderLogs = renderLogs;

  function appendLines(lines) {
    const box = $("#log-view");
    if (!box) return;
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    for (const line of lines) {
      const row = document.createElement("div");
      const text = line.line || "";
      const tone = /(error|traceback|exception|failed|fatal)/i.test(text)
        ? " err"
        : /warn/i.test(text)
        ? " warn"
        : /\b(ready|success|listening|uvicorn running|started)\b/i.test(text)
        ? " ok"
        : "";
      row.className = "log-line" + tone;
      row.innerHTML = '<span class="t">' + esc(clock(line.t)) + '</span><span class="txt">' + esc(text) + "</span>";
      box.appendChild(row);
    }
    while (box.childElementCount > 2500) box.removeChild(box.firstElementChild);
    if (state.logs.auto && stick) box.scrollTop = box.scrollHeight;
    if (!box.dataset.seeded) {
      box.dataset.seeded = "1";
      box.scrollTop = box.scrollHeight;
    }
  }

  async function pullLogs() {
    if (state.view !== "logs" || state.logs.busy || !state.data) return;
    const source = state.logs.source;
    state.logs.busy = true;
    try {
      const info = await apiFetch(
        "/api/logs?source=" + encodeURIComponent(source) + "&since=" + (state.logs.cursors[source] || 0) + "&limit=500"
      );
      if (state.logs.source !== source) return;
      state.logs.cursors[source] = info.cursor || 0;
      appendLines(info.lines || []);
    } catch {
      /* keep quiet */
    } finally {
      state.logs.busy = false;
    }
  }
  App.pullLogs = pullLogs;

  App.actions["logs-source"] = function (el) {
    const source = el.dataset.source || "engine";
    if (source === state.logs.source) return;
    state.logs.source = source;
    renderLogs();
  };

  App.actions["logs-clear"] = function () {
    const box = $("#log-view");
    if (box) {
      box.innerHTML = "";
      delete box.dataset.seeded;
    }
  };

  App.actions["logs-refresh"] = function () {
    const box = $("#log-view");
    if (box) {
      box.innerHTML = "";
      delete box.dataset.seeded;
    }
    state.logs.cursors[state.logs.source] = 0;
    pullLogs();
  };
})();
