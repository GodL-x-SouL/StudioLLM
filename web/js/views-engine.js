/* StudioLLM - model shelf and engine pages. */
(function () {
  "use strict";

  const App = window.Studio;
  const state = App.state;
  const { $, esc, bytes, rate, duration, num, toast, apiFetch, md } = App;

  /* ---------------------------------------------------------------- models */
  function badge(text, tone) {
    return '<span class="badge' + (tone ? " " + tone : "") + '">' + esc(text) + "</span>";
  }

  function fitClass(level) {
    if (level === "fits") return "ok";
    if (level === "tight") return "warn";
    if (level === "no" || level === "unsupported") return "bad";
    return "";
  }

  function glyph(name) {
    const words = String(name || "")
      .split(/\s+/)
      .map((word) => word.replace(/[^A-Za-z0-9]/g, ""))
      .filter(Boolean);
    const letters = words
      .slice(0, 2)
      .map((word) => word[0].toUpperCase())
      .join("");
    return letters || "M";
  }

  function downloadRow(model) {
    const dl = model.download || {};
    const active = ["starting", "downloading", "verifying", "cancelling"].includes(dl.state);
    if (!active) return "";
    const done = Number(dl.bytes_done || 0);
    const total = Number(dl.bytes_total || 0) || model.size_gb * 1e9;
    const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
    const bits = [];
    if (dl.state === "starting") bits.push("Starting…");
    else if (dl.state === "cancelling") bits.push("Cancelling…");
    else bits.push(Math.round(pct) + "%");
    if (dl.speed_bps) bits.push(rate(dl.speed_bps));
    if (dl.eta_seconds) bits.push(duration(dl.eta_seconds) + " left");
    return (
      '<div class="dl-row" data-dl-id="' + esc(model.id) + '">' +
      '<div class="dl-top"><b>' + esc(bits[0]) + "</b><span>" + bytes(done) + " / " + bytes(total) + "</span></div>" +
      '<div class="progress' + (dl.state === "starting" || !total ? " indeterminate" : "") + '"><i style="width:' + pct + '%"></i></div>' +
      '<div class="dl-top"><span>' + esc(bits.slice(1).join(" · ")) + '</span><span data-dl-speed>' + esc(dl.error || "") + "</span></div>" +
      "</div>"
    );
  }

  function modelCard(model) {
    const engine = (state.data && state.data.engine) || {};
    const isLoaded = !engine.demo && engine.model === model.id;
    const busy = isLoaded && ["starting", "ready", "stopping"].includes(engine.status);
    const dl = model.download || {};
    const downloading = ["starting", "downloading", "verifying", "cancelling"].includes(dl.state);
    const variant = model.variant || {};
    const fit = model.fit || {};

    const variants = (model.variants || [])
      .map((v) => {
        const label = v.label + (v.size_gb ? " · " + v.size_gb + " GB" : "");
        return (
          '<option value="' + esc(v.id) + '"' + (v.id === model.selected_variant ? " selected" : "") + ">" + esc(label) + "</option>"
        );
      })
      .join("");

    const actions = [];
    if (downloading) {
      actions.push('<button class="btn ghost small" data-model-action="cancel" data-id="' + esc(model.id) + '">' + (dl.state === "cancelling" ? "Cancelling…" : "Cancel download") + "</button>");
    } else {
      if (isLoaded && busy) {
        actions.push('<button class="btn danger small" data-model-action="stop" data-id="' + esc(model.id) + '">Stop engine</button>');
      } else if (model.downloaded) {
        actions.push('<button class="btn primary small" data-model-action="load" data-id="' + esc(model.id) + '">Load model</button>');
      } else {
        actions.push('<button class="btn primary small" data-model-action="download" data-id="' + esc(model.id) + '">Download ' + esc(variant.quant || "weights") + "</button>");
      }
      if (model.downloaded) {
        actions.push('<button class="btn ghost small" data-model-action="delete" data-id="' + esc(model.id) + '">Delete files</button>');
      }
    }

    const coverBadges = [
      badge(model.params || "model", "violet"),
      badge(model.context_label || "", ""),
      model.vision ? badge("vision", "teal") : "",
    ]
      .filter(Boolean)
      .join("");

    return (
      '<article class="card model-card" style="--mc:' + esc(model.color || "#c6a56b") + '">' +
      '<div class="model-cover"><span class="model-glyph">' + esc(glyph(model.name)) + '</span><div class="model-cover-badges">' + coverBadges + "</div></div>" +
      '<div class="model-body">' +
      '<div class="model-top"><div><h3 class="model-name">' + esc(model.name) + '</h3><div class="model-org">' + esc(model.org || "") + "</div></div>" +
      (model.downloaded ? badge("downloaded", "green") : badge("not on disk", "grey")) +
      "</div>" +
      '<p class="model-tagline">' + esc(model.tagline || "") + "</p>" +
      '<p class="model-desc">' + esc(model.description || "") + "</p>" +
      '<div class="model-facts">' +
      '<div class="fact"><b>' + esc(variant.quant || "—") + "</b><span>quant</span></div>" +
      '<div class="fact"><b>' + esc(model.size_gb ? model.size_gb + " GB" : "—") + "</b><span>on disk</span></div>" +
      '<div class="fact"><b>' + esc(model.license || "—") + "</b><span>license</span></div>" +
      "</div>" +
      '<div class="variant-row"><select data-variant-for="' + esc(model.id) + '">' + variants + "</select></div>" +
      '<div class="fit"><div class="fit-line"><span>Fit on this machine</span><b class="' + fitClass(fit.level) + '">' + esc((fit.level || "unknown").toUpperCase()) + "</b></div>" +
      '<div class="fit-line"><span>' + esc(fit.message || "") + "</span></div></div>" +
      (model.download && model.download.state === "error"
        ? '<div class="cmd" style="max-height:96px;color:var(--red)">' + esc(model.download.error || "Download failed.") + "</div>"
        : "") +
      downloadRow(model) +
      '<div class="model-actions">' + actions.join("") + "</div>" +
      "</div></article>"
    );
  }

  function renderModels() {
    const host = $("#view-models");
    const data = state.data;
    if (!host || !data) return;
    host.innerHTML =
      '<div class="page-head"><div><h2>Models</h2><p>Two families ship with the studio. Each one lists ready-to-serve builds; the 4-bit builds are the ones made for two T4s.</p></div>' +
      '<div class="head-actions"><button class="btn ghost" data-action="add-custom">Add Hugging Face model</button>' +
      '<button class="btn" data-action="refresh-state">Refresh hardware</button></div></div>' +
      '<div class="model-grid">' + data.models.map(modelCard).join("") + "</div>" +
      '<div class="card pad" style="margin-top:18px"><div class="kv">' +
      '<div class="kv-row"><span>Models directory</span><b class="mono">' + esc(data.app.models_dir) + "</b></div>" +
      '<div class="kv-row"><span>Free disk</span><b>' + esc(data.hardware.disk_free_gb) + " GB of " + esc(data.hardware.disk_total_gb) + " GB</b></div>" +
      '<div class="kv-row"><span>Note on naming</span><b>“Inkling 4 Mini” is listed here by its real name, Inkling 2 Mini.</b></div>' +
      "</div></div>";
    if (App.refreshSelects) App.refreshSelects(host);
  }
  App.renderModels = renderModels;

  App.updateModelProgress = function () {
    const data = state.data;
    if (!data) return;
    for (const model of data.models || []) {
      const row = document.querySelector('[data-dl-id="' + model.id + '"]');
      if (!row) continue;
      const dl = model.download || {};
      const done = Number(dl.bytes_done || 0);
      const total = Number(dl.bytes_total || 0) || model.size_gb * 1e9;
      const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
      const bar = row.querySelector(".progress > i");
      const top = row.querySelectorAll(".dl-top")[0];
      const bottom = row.querySelectorAll(".dl-top")[1];
      if (bar) bar.style.width = pct + "%";
      if (top) {
        top.children[0].textContent = dl.state === "starting" ? "Starting…" : dl.state === "cancelling" ? "Cancelling…" : Math.round(pct) + "%";
        top.children[1].textContent = bytes(done) + " / " + bytes(total);
      }
      if (bottom) {
        const bits = [];
        if (dl.speed_bps) bits.push(rate(dl.speed_bps));
        if (dl.eta_seconds) bits.push(duration(dl.eta_seconds) + " left");
        bottom.children[0].textContent = bits.join(" · ");
        bottom.children[1].textContent = dl.error || "";
      }
    }
  };

  App.actions.refreshState = function () {
    App.refresh(true).then((data) => {
      if (data) {
        toast("Hardware refreshed.", "ok");
        if (state.view === "models") renderModels();
      }
    });
  };

  App.actions.addCustom = function () {
    const modal = App.openModal(
      '<div class="modal-head"><div><h3>Add a Hugging Face model</h3><p>Any repo id works. vLLM will read its config.json at load time.</p></div>' +
        '<button class="icon-btn" data-action="modal-close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
        '<div class="modal-body"><form id="custom-form" class="stack">' +
        '<div class="form-grid">' +
        '<label class="field"><span>Display name</span><input name="name" placeholder="My model" required></label>' +
        '<label class="field"><span>Hugging Face repo</span><input name="repo" placeholder="org/model-name" required></label>' +
        '<label class="field"><span>Approx size (GB)</span><input name="size_gb" type="number" step="0.1" min="0" placeholder="18"></label>' +
        '<label class="field"><span>Quant</span><input name="quant" placeholder="AWQ / GPTQ / BF16"></label>' +
        '<label class="field"><span>Context tokens</span><input name="context_tokens" type="number" value="32768"></label>' +
        '<label class="field"><span>Default max model len</span><input name="max_model_len" type="number" value="8192"></label>' +
        '<label class="field"><span>Tool-call parser <em>optional</em></span><input name="tool_parser" placeholder="qwen4 / inkling / hermes"></label>' +
        '<label class="field"><span>Reasoning parser <em>optional</em></span><input name="reasoning_parser" placeholder="qwen4 / inkling"></label>' +
        "</div>" +
        '<label class="field"><span>Notes</span><textarea name="description" rows="3" placeholder="What is this build for?"></textarea></label>' +
        '<label class="switch"><div><strong>Vision input</strong><small>Accepts images as well as text.</small></div><input type="checkbox" name="vision"></label>' +
        '<label class="switch"><div><strong>Trust remote code</strong><small>Needed by some community architectures.</small></div><input type="checkbox" name="trust_remote_code"></label>' +
        "</form></div>" +
        '<div class="modal-foot"><button class="btn ghost" data-action="modal-close">Cancel</button><button class="btn primary" id="custom-save">Add model</button></div>'
    );
    modal.querySelector("#custom-save").onclick = async () => {
      const form = modal.querySelector("#custom-form");
      const body = {
        name: form.name.value,
        repo: form.repo.value,
        size_gb: Number(form.size_gb.value) || 0,
        quant: form.quant.value,
        context_tokens: Number(form.context_tokens.value) || 32768,
        max_model_len: Number(form.max_model_len.value) || 8192,
        tool_parser: form.tool_parser.value,
        reasoning_parser: form.reasoning_parser.value,
        description: form.description.value,
        vision: form.vision.checked,
        trust_remote_code: form.trust_remote_code.checked,
      };
      try {
        await apiFetch("/api/models/custom", { method: "POST", body: JSON.stringify(body) });
        App.closeModal();
        toast("Model added to the shelf.", "ok");
        await App.refresh(true);
        if (state.view === "models") renderModels();
      } catch (error) {
        toast(error.message, "err");
      }
    };
  };

  App.setVariant = async function (modelId, variant) {
    try {
      await apiFetch("/api/models/" + encodeURIComponent(modelId) + "/variant", {
        method: "POST",
        body: JSON.stringify({ variant }),
      });
      await App.refresh(true);
      if (state.view === "models") renderModels();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.downloadModel = async function (modelId) {
    const model = (state.data.models || []).find((m) => m.id === modelId);
    if (!model) return;
    try {
      toast("Starting download of " + model.name + ".", "ok");
      await apiFetch("/api/models/" + encodeURIComponent(modelId) + "/download", {
        method: "POST",
        body: JSON.stringify({ variant: model.selected_variant }),
      });
      await App.refresh(true);
      if (state.view === "models") renderModels();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.cancelDownload = async function (modelId) {
    try {
      await apiFetch("/api/models/" + encodeURIComponent(modelId) + "/cancel", { method: "POST" });
      toast("Cancelling download…", "ok");
      await App.refresh(true);
      if (state.view === "models") renderModels();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.loadModel = async function (modelId) {
    const engine = (state.data && state.data.engine) || {};
    if (engine.demo) {
      toast("Demo mode: the simulated engine is already running. Start without --demo to launch vLLM.", "err");
      return;
    }
    try {
      toast("Starting the engine…", "ok");
      await apiFetch("/api/engine/start", {
        method: "POST",
        body: JSON.stringify({ model: modelId, save_run: true }),
      });
      await App.refresh(true);
      if (state.view === "models") renderModels();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.stopEngine = async function () {
    try {
      await apiFetch("/api/engine/stop", { method: "POST" });
      toast("Engine stopped.", "ok");
      await App.refresh(true);
      if (state.view === "models") renderModels();
      if (state.view === "engine") App.renderEngine();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.deleteModel = async function (modelId) {
    const model = (state.data.models || []).find((m) => m.id === modelId);
    if (!model) return;
    const ok = await App.confirmDialog(
      "Delete model files?",
      "This removes " + model.name + " (" + model.selected_variant + ") from disk. The card stays on the shelf so you can download it again.",
      "Delete files"
    );
    if (!ok) return;
    try {
      const remove = model.builtin ? 0 : 1;
      await apiFetch("/api/models/" + encodeURIComponent(modelId) + "?files=1&remove=" + remove, { method: "DELETE" });
      toast("Files deleted.", "ok");
      await App.refresh(true);
      if (state.view === "models") renderModels();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  /* ---------------------------------------------------------------- engine */
  function engineEntry() {
    const data = state.data;
    if (!data) return null;
    const models = data.models || [];
    let id = state.engineModel;
    if (data.engine && data.engine.model) id = data.engine.model;
    let entry = models.find((m) => m.id === id);
    if (!entry) entry = models.find((m) => m.downloaded) || models[0];
    if (entry) {
      state.engineModel = entry.id;
      localStorage.setItem(App.LS.model, JSON.stringify(entry.id));
      state.chatModel = entry.id;
    }
    return entry || null;
  }

  function statusOrb(status) {
    if (status === "ready") return "live";
    if (status === "starting" || status === "stopping") return "busy";
    if (status === "error") return "err";
    return "";
  }

  function engineHero(entry) {
    const data = state.data;
    const engine = data.engine || {};
    const status = engine.status || "stopped";
    const titles = {
      ready: engine.demo ? "Demo engine is ready" : "Model is serving",
      starting: "Loading model into vLLM",
      stopping: "Stopping vLLM",
      error: "Engine stopped with an error",
      stopped: "No engine running",
    };
    const subtitles = {
      ready: engine.demo
        ? "Replies are simulated. Load real weights to use the GPUs."
        : "OpenAI-compatible endpoint is live on port " + engine.port + (engine.ready_at ? " · ready " + App.ago(engine.ready_at) : ""),
      starting: "Watch the log for weight loading and CUDA graph progress. The first load can take several minutes.",
      stopping: "Waiting for worker processes to exit.",
      error: engine.error || "Check the engine log.",
      stopped: "Pick a downloaded build and start it. The /v1 proxy waits for it.",
    };
    const fit = entry && entry.fit ? entry.fit : { level: "unknown", message: "" };
    const facts = [
      ["Status", status],
      ["Backend port", engine.port || (entry && entry.run.backend_port) || "—"],
      ["Uptime", engine.uptime ? duration(engine.uptime) : "—"],
      ["PID", engine.pid || "—"],
      ["Model", engine.model_name || (entry && entry.name) || "—"],
      ["Variant", engine.variant || (entry && entry.selected_variant) || "—"],
    ];
    return (
      '<div class="engine-state"><div class="state-orb ' + statusOrb(status) + '">' +
      '<svg viewBox="0 0 24 24"><path d="M5 5h14v5H5zM5 14h14v5H5zM9 8h6M9 17h6"/></svg></div>' +
      "<div><h3>" + esc(titles[status] || status) + "</h3><p>" + esc(subtitles[status] || "") + "</p></div>" +
      '<div style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">' +
      (engine.demo ? badge("demo", "amber") : "") +
      (engine.pid ? badge("pid " + engine.pid, "green") : "") +
      "</div></div>" +
      (engine.error
        ? '<div class="cmd" style="max-height:170px;color:var(--red);border-color:rgba(255,111,125,.3)">' + esc(engine.error) + "</div>"
        : "") +
      '<div class="engine-facts">' +
      facts.map((f) => '<div class="fact"><span>' + esc(f[0]) + "</span><b>" + esc(f[1]) + "</b></div>").join("") +
      "</div>" +
      (entry
        ? '<div class="fit"><div class="fit-line"><span>Hardware fit · ' + esc(entry.selected_variant) + '</span><b class="' + fitClass(fit.level) + '">' + esc((fit.level || "").toUpperCase()) + "</b></div>" +
          '<div class="fit-line"><span>' + esc(fit.message || "") + "</span></div></div>"
        : "") +
      (entry && entry.command_preview
        ? '<div><div class="fit-line" style="margin-bottom:6px"><span>Command preview</span></div><div class="cmd">' + esc(entry.command_preview) + "</div></div>"
        : "")
    );
  }

  function engineForm(entry) {
    const run = Object.assign({}, (entry && entry.run) || {});
    const models = (state.data.models || [])
      .map((m) => '<option value="' + esc(m.id) + '"' + (entry && m.id === entry.id ? " selected" : "") + ">" + esc(m.name) + (m.downloaded ? "" : " · not downloaded") + "</option>")
      .join("");
    return (
      '<form id="engine-form" class="stack">' +
      '<label class="field"><span>Model</span><select id="engine-model">' + models + "</select></label>" +
      '<div class="form-grid">' +
      '<label class="field"><span>Tensor parallel size</span><input name="tensor_parallel_size" type="number" min="1" max="8" value="' + num(run.tensor_parallel_size, 2) + '"><small>2 for two T4s.</small></label>' +
      '<label class="field"><span>Max model length</span><input name="max_model_len" type="number" min="256" max="1048576" step="256" value="' + num(run.max_model_len, 8192) + '"><small>Context window to reserve.</small></label>' +
      '<label class="field"><span>GPU memory utilization</span><input name="gpu_memory_utilization" type="number" min="0.1" max="0.99" step="0.01" value="' + num(run.gpu_memory_utilization, 0.9) + '"><small>Fraction of each card vLLM may reserve.</small></label>' +
      '<label class="field"><span>Max concurrent sequences</span><input name="max_num_seqs" type="number" min="1" max="512" value="' + num(run.max_num_seqs, 8) + '"><small>Higher helps many agents, costs KV cache.</small></label>' +
      '<label class="field"><span>CPU offload (GB)</span><input name="cpu_offload_gb" type="number" min="0" max="512" step="1" value="' + num(run.cpu_offload_gb, 0) + '"><small>Use system RAM when weights exceed VRAM.</small></label>' +
      '<label class="field"><span>Dtype</span><select name="dtype">' +
      ["float16", "bfloat16", "float32"].map((d) => '<option value="' + d + '"' + (run.dtype === d ? " selected" : "") + ">" + d + "</option>").join("") +
      "</select><small>T4 supports float16 only.</small></label>" +
      "</div>" +
      '<label class="switch"><div><strong>Prefix caching</strong><small>Reuse shared prompt prefixes between agent calls.</small></div><input type="checkbox" name="enable_prefix_caching"' + (run.enable_prefix_caching ? " checked" : "") + "></label>" +
      '<label class="switch"><div><strong>Eager mode</strong><small>Skip CUDA graphs. Slower, but more forgiving on T4.</small></div><input type="checkbox" name="enforce_eager"' + (run.enforce_eager ? " checked" : "") + "></label>" +
      '<label class="switch"><div><strong>Trust remote code</strong><small>Load custom architectures from the repo.</small></div><input type="checkbox" name="trust_remote_code"' + (run.trust_remote_code !== false ? " checked" : "") + "></label>" +
      '<label class="field"><span>Extra vLLM arguments</span><input name="extra_args" placeholder="--speculative-config {...}" value="' + esc(run.extra_args || "") + '"><small>Appended verbatim to the launch command.</small></label>' +
      '<div class="row" style="margin-top:4px">' +
      '<button class="btn primary" type="submit">Save &amp; start</button>' +
      '<button class="btn ghost" type="button" data-engine-action="save">Save only</button>' +
      '<button class="btn ghost" type="button" data-engine-action="demo">Try demo engine</button>' +
      '<button class="btn danger" type="button" data-engine-action="stop">Stop</button>' +
      "</div></form>"
    );
  }

  function renderEngine() {
    const host = $("#view-engine");
    const data = state.data;
    if (!host || !data) return;
    const entry = engineEntry();
    host.innerHTML =
      '<div class="page-head"><div><h2>Engine</h2><p>vLLM runs as a child process. The studio keeps its log, health-checks it and forwards <code class="mono">/v1</code> to it.</p></div>' +
      '<div class="head-actions"><button class="btn ghost" data-action="engine-check">Check environment</button></div></div>' +
      '<div class="engine-grid"><div class="stack">' +
      '<div class="card engine-hero" id="engine-hero"></div>' +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Launch settings</h3><p class="card-sub">Saved per model. The defaults are tuned for two T4s.</p></div></div>' +
      '<div class="card-body">' + engineForm(entry) + "</div></div>" +
      "</div><div class=\"stack\">" +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Environment</h3><p class="card-sub">Python and vLLM actually used by the engine.</p></div></div>' +
      '<div class="card-body" id="env-check"><p class="muted small" style="margin:0">Not checked yet. Press “Check environment” above.</p></div></div>' +
      '<div class="card"><div class="card-head"><div><h3 class="card-title">Engine log</h3><p class="card-sub">Last few hundred lines. The full log is in Logs.</p></div></div>' +
      '<div class="card-body"><div class="log-mini" id="engine-log"></div></div></div>' +
      "</div></div>";

    const hero = $("#engine-hero");
    if (hero) hero.innerHTML = engineHero(entry);

    const form = $("#engine-form");
    if (form) {
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        App.startEngine();
      });
      const select = $("#engine-model");
      if (select) {
        select.addEventListener("change", () => {
          state.engineModel = select.value;
          localStorage.setItem(App.LS.model, JSON.stringify(select.value));
          renderEngine();
        });
      }
    }
    if (App.refreshSelects) App.refreshSelects(host);
    state.logs.miniCursor = 0;
    pullMiniLog(true);
  }
  App.renderEngine = renderEngine;

  function updateEngineHero() {
    const hero = $("#engine-hero");
    if (!hero || !state.data) return;
    hero.innerHTML = engineHero(engineEntry());
  }
  App.updateEngineHero = updateEngineHero;

  function collectRun() {
    const form = $("#engine-form");
    if (!form) return null;
    return {
      tensor_parallel_size: num(form.tensor_parallel_size.value, 2),
      max_model_len: num(form.max_model_len.value, 8192),
      gpu_memory_utilization: num(form.gpu_memory_utilization.value, 0.9),
      max_num_seqs: num(form.max_num_seqs.value, 8),
      cpu_offload_gb: num(form.cpu_offload_gb.value, 0),
      dtype: form.dtype.value,
      enable_prefix_caching: form.enable_prefix_caching.checked,
      enforce_eager: form.enforce_eager.checked,
      trust_remote_code: form.trust_remote_code.checked,
      extra_args: form.extra_args.value,
    };
  }

  async function saveRun(entry, run) {
    await apiFetch("/api/models/" + encodeURIComponent(entry.id) + "/run", {
      method: "POST",
      body: JSON.stringify({ run }),
    });
  }

  App.startEngine = async function () {
    const entry = engineEntry();
    if (!entry) {
      toast("No model selected.", "err");
      return;
    }
    const run = collectRun();
    try {
      toast("Starting vLLM for " + entry.name + "…", "ok");
      await saveRun(entry, run);
      await apiFetch("/api/engine/start", {
        method: "POST",
        body: JSON.stringify({ model: entry.id, save_run: true, run }),
      });
      await App.refresh(true);
      renderEngine();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.actions["engine-save"] = async function () {
    const entry = engineEntry();
    const run = collectRun();
    if (!entry || !run) return;
    try {
      await saveRun(entry, run);
      toast("Launch settings saved.", "ok");
      await App.refresh(true);
      updateEngineHero();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.actions["engine-demo"] = async function () {
    const entry = engineEntry();
    if (!entry) return;
    try {
      await apiFetch("/api/engine/start", {
        method: "POST",
        body: JSON.stringify({ model: entry.id, demo: true }),
      });
      toast("Demo engine is live.", "ok");
      await App.refresh(true);
      renderEngine();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.actions["engine-check"] = async function () {
    const box = $("#env-check");
    if (box) box.innerHTML = '<p class="muted small" style="margin:0">Checking the Python environment… vLLM imports can take a while.</p>';
    try {
      const info = await apiFetch("/api/engine/check?refresh=1");
      if (!box) return;
      const python = info.python_info || {};
      const vllm = info.vllm || {};
      box.innerHTML =
        '<div class="kv">' +
        '<div class="kv-row"><span>Python</span><b class="mono">' + esc(info.python) + "</b></div>" +
        '<div class="kv-row"><span>Version</span><b>' + esc(python.ok ? python.version : "unavailable") + "</b></div>" +
        '<div class="kv-row"><span>vLLM</span><b class="' + (vllm.installed ? "ok" : "") + '">' + esc(vllm.installed ? vllm.version : "not installed") + "</b></div>" +
        "</div>" +
        (!python.ok && python.error ? '<div class="cmd" style="margin-top:10px;color:var(--red)">' + esc(python.error) + "</div>" : "") +
        (!vllm.installed && vllm.error ? '<div class="cmd" style="margin-top:10px;color:var(--amber);max-height:120px">' + esc(vllm.error) + "</div>" : "");
    } catch (error) {
      if (box) box.innerHTML = '<p class="small" style="margin:0;color:var(--red)">' + esc(error.message) + "</p>";
    }
  };

  App.startTunnel = async function () {
    try {
      toast("Starting Cloudflare quick tunnel…", "ok");
      await apiFetch("/api/tunnel/start", { method: "POST" });
      await App.refresh(true);
      if (state.view === "api") App.renderApi();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  App.stopTunnel = async function () {
    try {
      await apiFetch("/api/tunnel/stop", { method: "POST" });
      toast("Tunnel stopped.", "ok");
      await App.refresh(true);
      if (state.view === "api") App.renderApi();
    } catch (error) {
      toast(error.message, "err");
    }
  };

  async function pullMiniLog(force) {
    if (!state.data) return;
    const box = $("#engine-log");
    if (!box) return;
    if (force) {
      box.innerHTML = "";
      state.logs.miniCursor = 0;
    }
    try {
      const info = await apiFetch(
        "/api/logs?source=engine&since=" + (state.logs.miniCursor || 0) + "&limit=160"
      );
      const lines = info.lines || [];
      state.logs.miniCursor = info.cursor || 0;
      if (lines.length) {
        const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
        for (const line of lines) {
          const el = document.createElement("div");
          el.textContent = line.line;
          el.className = "log-line" + (/(error|traceback|exception|failed)/i.test(line.line) ? " err" : /warn/i.test(line.line) ? " warn" : "");
          box.appendChild(el);
        }
        while (box.childElementCount > 500) box.removeChild(box.firstElementChild);
        if (stick || force) box.scrollTop = box.scrollHeight;
      }
    } catch {
      /* engine log is best effort */
    }
  }
  App.pullMiniLog = pullMiniLog;

  App.actions["engine-refresh"] = function () {
    pullMiniLog(true);
  };

  App.actions["engine-stop"] = function () {
    App.stopEngine();
  };

  App.handleModelAction = function (el) {
    const id = el.dataset.id;
    const kind = el.dataset.modelAction || el.dataset.kind;
    if (kind === "download") App.downloadModel(id);
    else if (kind === "cancel") App.cancelDownload(id);
    else if (kind === "load") App.loadModel(id);
    else if (kind === "stop") App.stopEngine();
    else if (kind === "delete") App.deleteModel(id);
  };
  App.actions["model-action"] = App.handleModelAction;
})();
