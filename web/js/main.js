/* StudioLLM - boot, navigation, state polling and event dispatch. */
(function () {
  "use strict";

  const App = window.Studio;
  const state = App.state;
  const { $, $$, esc, toast } = App;

  const TITLES = {
    chat: ["Chat", "Talk to the model served by vLLM."],
    models: ["Models", "Download builds and decide what runs on this machine."],
    engine: ["Engine", "Launch, tune and watch the vLLM server."],
    api: ["API & tunnel", "One public URL for the UI and the OpenAI API."],
    settings: ["Settings", "Paths, access and defaults."],
    logs: ["Logs", "Everything the studio, the tunnel and vLLM are saying."],
  };

  /* ------------------------------------------------------------------ top */
  function enginePill(engine) {
    const pill = $("#engine-pill");
    if (!pill) return;
    const status = (engine && engine.status) || "stopped";
    pill.className = "status-pill";
    let text = "No engine";
    if (status === "ready") {
      pill.classList.add("live");
      text = engine.demo ? "Demo ready" : engine.model_name || engine.model || "Ready";
    } else if (status === "starting") {
      pill.classList.add("warn");
      text = "Starting engine";
    } else if (status === "stopping") {
      pill.classList.add("warn");
      text = "Stopping";
    } else if (status === "error") {
      pill.classList.add("err");
      text = "Engine error";
    }
    pill.innerHTML = "<i></i><b>" + esc(text) + "</b>";
    pill.title = status === "error" && engine.error ? engine.error : "Engine: " + status;
  }

  function tunnelPill(tunnel) {
    const pill = $("#tunnel-pill");
    if (!pill) return;
    const status = (tunnel && tunnel.status) || "idle";
    pill.className = "status-pill tunnel";
    let text = "Tunnel off";
    if (status === "connected") {
      pill.classList.add("live");
      text = "Tunnel live";
    } else if (status === "installing") {
      pill.classList.add("warn");
      text = "Installing tunnel";
    } else if (status === "starting" || status === "connecting") {
      pill.classList.add("warn");
      text = "Connecting tunnel";
    } else if (status === "error") {
      pill.classList.add("err");
      text = "Tunnel error";
    }
    pill.innerHTML = "<i></i><b>" + esc(text) + "</b>";
    pill.title = tunnel && tunnel.url ? tunnel.url : "Cloudflare quick tunnel";
  }

  function paintTop(data) {
    enginePill(data.engine);
    tunnelPill(data.tunnel);
    const demoPill = $("#demo-pill");
    if (demoPill) {
      const demo = data.app.demo || (data.engine && data.engine.demo);
      demoPill.classList.toggle("hidden", !demo);
    }

    const mini = $("#gpu-mini");
    if (mini) {
      const hw = data.hardware || {};
      const cards = hw.gpus || [];
      if (!cards.length) {
        mini.innerHTML =
          '<span class="dot off"></span><div><strong>No NVIDIA GPU</strong><small>demo / API work without one</small></div>';
      } else {
        const first = cards[0];
        const name = (cards.length > 1 ? cards.length + "× " : "") + first.name;
        mini.innerHTML =
          '<span class="dot"></span><div><strong title="' + esc(name) + '">' + esc(name) + "</strong><small>" +
          esc(hw.vram_total_gb) + " GB VRAM · " + esc(hw.ram_total_gb) + " GB RAM</small></div>";
        mini.title =
          cards.map((c) => "#" + c.index + " " + c.name + " — " + c.vram_used_gb + "/" + c.vram_total_gb + " GB").join("\n") +
          "\nDriver " + (first.driver || "?");
      }
    }
    document.title = "StudioLLM · " + (data.engine && data.engine.status === "ready" ? data.engine.model_name || "ready" : "control room");
  }

  function modelsSig(data) {
    return JSON.stringify({
      engine: [data.engine.model, data.engine.status, data.engine.demo],
      models: (data.models || []).map((m) => [
        m.id,
        m.selected_variant,
        m.downloaded,
        m.download && m.download.state,
        m.download && m.download.bytes_total,
        m.fit && m.fit.level,
        m.download && m.download.error,
      ]),
    });
  }

  App.onState = function (data) {
    paintTop(data);
    App.syncChatModels();

    const sig = modelsSig(data);
    if (state.view === "models") {
      if (sig !== state.modelsSig) {
        state.modelsSig = sig;
        App.renderModels();
      } else {
        App.updateModelProgress();
      }
    } else {
      state.modelsSig = sig;
    }

    if (state.view === "engine") {
      const engine = data.engine || {};
      if (!state.engineRendered) {
        App.renderEngine();
        state.engineRendered = true;
        state.engineSeen = engine.model;
      } else {
        if (engine.model && engine.model !== state.engineSeen) {
          state.engineSeen = engine.model;
          App.renderEngine();
        } else {
          App.updateEngineHero();
        }
      }
    }

    if (state.view === "api" && App.apiSig(data) !== state.apiSig) App.renderApi();

    if (state.view === "settings" && !state.settingsRendered) {
      App.renderSettings();
      state.settingsRendered = true;
    }

    if (state.view === "chat" && !state.chatRendered) {
      App.renderChat();
      App.renderConvoList();
      App.syncChatModels();
      state.chatRendered = true;
    }
  };

  App.onOffline = function () {
    if (state.offline) return;
    toast("Studio server is unreachable. Retrying…", "err");
    const pill = $("#engine-pill");
    if (pill) pill.innerHTML = "<i></i><b>Studio offline</b>";
  };

  /* ------------------------------------------------------------ navigation */
  function go(view, silent) {
    if (!TITLES[view]) view = "chat";
    state.view = view;
    $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === view));
    $$(".view").forEach((section) => section.classList.toggle("active", section.id === "view-" + view));
    const title = TITLES[view];
    const titleEl = $("#view-title");
    const subEl = $("#view-sub");
    if (titleEl) titleEl.textContent = title[0];
    if (subEl) subEl.textContent = title[1];
    if (!silent && location.hash !== "#" + view) {
      try {
        history.replaceState(null, "", "#" + view);
      } catch {
        location.hash = view;
      }
    }
    closeNav();

    if (view === "chat") {
      App.renderChat();
      App.renderConvoList();
      App.syncChatModels();
      state.chatRendered = true;
      const prompt = $("#prompt");
      if (prompt && window.innerWidth > 760) prompt.focus();
    } else if (view === "models") {
      if (state.data) {
        state.modelsSig = modelsSig(state.data);
        App.renderModels();
      }
    } else if (view === "engine") {
      state.engineRendered = false;
      if (state.data) {
        App.renderEngine();
        state.engineRendered = true;
        state.engineSeen = state.data.engine.model;
      }
    } else if (view === "api") {
      if (state.data) App.renderApi();
    } else if (view === "settings") {
      state.settingsRendered = false;
      if (state.data) {
        App.renderSettings();
        state.settingsRendered = true;
      }
    } else if (view === "logs") {
      App.renderLogs();
    }
    if (App.refreshSelects) App.refreshSelects($("#view-" + view) || document);
  }
  App.go = go;

  function openNav() {
    const nav = $("#nav");
    const scrim = $("#nav-scrim");
    if (nav) nav.classList.add("open");
    if (scrim) scrim.classList.add("show");
  }
  function closeNav() {
    const nav = $("#nav");
    const scrim = $("#nav-scrim");
    if (nav) nav.classList.remove("open");
    if (scrim) scrim.classList.remove("show");
  }

  /* ------------------------------------------------------------ dispatch -- */
  const camel = (name) => String(name).replace(/-([a-z])/g, (m, c) => c.toUpperCase());

  document.addEventListener("click", (event) => {
    const nav = event.target.closest(".nav-item[data-view]");
    if (nav) {
      go(nav.dataset.view);
      return;
    }

    const modelBtn = event.target.closest("[data-model-action]");
    if (modelBtn) {
      App.handleModelAction(modelBtn);
      return;
    }

    const engineBtn = event.target.closest("[data-engine-action]");
    if (engineBtn) {
      const kind = engineBtn.dataset.engineAction;
      const fn = App.actions["engine-" + kind];
      if (fn) fn(engineBtn);
      return;
    }

    const el = event.target.closest("[data-action]");
    if (!el) return;
    const name = el.dataset.action;
    const fn = App.actions[name] || App.actions[camel(name)];
    if (!fn) {
      // eslint-disable-next-line no-console
      console.warn("Unknown action", name);
      return;
    }
    fn(el);
  });

  document.addEventListener("change", (event) => {
    const target = event.target;
    if (target.matches("[data-variant-for]")) {
      App.setVariant(target.dataset.variantFor, target.value);
    } else if (target.id === "chat-model") {
      state.chatModel = target.value;
      localStorage.setItem(App.LS.model, JSON.stringify(target.value));
      App.updateComposer();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.target.id !== "prompt") return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      const form = $("#composer");
      if (form) form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    }
  });

  /* -------------------------------------------------------------- composer */
  function autoGrow(textarea) {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = Math.min(220, textarea.scrollHeight) + "px";
  }

  function bind() {
    const menuBtn = $("#menu-btn");
    if (menuBtn) menuBtn.addEventListener("click", openNav);

    const navScrim = $("#nav-scrim");
    if (navScrim) navScrim.addEventListener("click", closeNav);

    const newChat = $("#new-chat");
    if (newChat) newChat.addEventListener("click", () => App.actions["new-chat"]());

    const params = $("#chat-params");
    if (params) params.addEventListener("click", () => App.actions["chat-params"]());

    const exportBtn = $("#chat-export");
    if (exportBtn) exportBtn.addEventListener("click", () => App.actions["chat-export"]());

    const stop = $("#stop-btn");
    if (stop) stop.addEventListener("click", () => App.actions["stop-stream"]());

    const prompt = $("#prompt");
    if (prompt) {
      prompt.addEventListener("input", () => autoGrow(prompt));
      autoGrow(prompt);
    }

    const composer = $("#composer");
    if (composer) {
      composer.addEventListener("submit", (event) => {
        event.preventDefault();
        const field = $("#prompt");
        const text = field ? field.value.trim() : "";
        if (!text) return;
        if (field) {
          field.value = "";
          autoGrow(field);
        }
        App.sendMessage(text);
      });
    }
  }

  /* ----------------------------------------------------------------- boot */
  async function boot() {
    const stored = localStorage.getItem(App.LS.theme);
    App.applyTheme(stored || "dark");
    bind();

    const hash = (location.hash || "").replace("#", "");
    go(TITLES[hash] ? hash : "chat", true);

    const data = await App.refresh(true);
    if (data && !stored && data.settings && data.settings.theme) {
      App.applyTheme(data.settings.theme);
    }
    if (!data && state.key) {
      // If a stale key is stored, the lock screen will retry with it.
      App.showLock();
    }

    setInterval(() => {
      if (!document.hidden) App.refresh(false);
    }, 2400);

    setInterval(() => {
      if (!document.hidden && state.view === "logs") App.pullLogs();
    }, 1500);

    setInterval(() => {
      if (!document.hidden && state.view === "engine") App.pullMiniLog(false);
    }, 2800);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
