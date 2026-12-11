/* StudioLLM - conversations and streaming chat. */
(function () {
  "use strict";

  const App = window.Studio;
  const state = App.state;
  const { $, esc, md, toast, uid, clock, tokens, saveConvos, saveChatPrefs, apiFetch } = App;

  let painted = 0;

  /* --------------------------------------------------------- conversations */
  function ensureConvo() {
    let convo = state.convos.find((c) => c.id === state.active);
    if (!convo) {
      convo = {
        id: uid(),
        title: "New chat",
        messages: [],
        updated: Date.now(),
      };
      state.convos.unshift(convo);
      state.active = convo.id;
      saveConvos();
    }
    return convo;
  }
  App.ensureConvo = ensureConvo;

  function currentModel() {
    const select = $("#chat-model");
    const chosen = (select && select.value) || state.chatModel;
    if (chosen) return chosen;
    const data = state.data;
    if (data && data.engine && data.engine.model) return data.engine.model;
    if (data && data.models && data.models.length) return data.models[0].id;
    return "demo";
  }
  App.currentModel = currentModel;

  function modelName(id) {
    const data = state.data;
    const found = data && (data.models || []).find((m) => m.id === id);
    return found ? found.name : id || "model";
  }

  function syncChatModels() {
    const data = state.data;
    const select = $("#chat-model");
    if (!data || !select) return;
    const models = data.models || [];
    const engine = data.engine || {};
    const ids = models.map((m) => m.id);

    if (!ids.length) {
      select.innerHTML = '<option value="">No models</option>';
      select.disabled = true;
      if (App.refreshSelect) App.refreshSelect(select);
      updateComposer();
      return;
    }
    select.disabled = false;
    let chosen = select.value || state.chatModel || engine.model;
    if (!ids.includes(chosen)) {
      chosen = (engine.status === "ready" && engine.model) || (models.find((m) => m.downloaded) || models[0]).id;
    }
    const html = models
      .map((m) => '<option value="' + esc(m.id) + '">' + esc(m.name) + (m.downloaded || engine.demo ? "" : " (not downloaded)") + "</option>")
      .join("");
    if (select.dataset.render !== html) {
      select.innerHTML = html;
      select.dataset.render = html;
    }
    select.value = chosen;
    state.chatModel = chosen;
    if (App.refreshSelect) App.refreshSelect(select);

    const note = $("#chat-model-note");
    if (note) {
      if (engine.status === "ready") {
        note.textContent = (engine.model_name || engine.model) + (engine.demo ? " · demo" : "") + (engine.port ? " · port " + engine.port : "");
      } else if (engine.status === "starting") {
        note.textContent = "Engine starting…";
      } else {
        note.textContent = "No engine ready";
      }
    }
    updateComposer();
  }
  App.syncChatModels = syncChatModels;

  function updateComposer() {
    const model = currentModel();
    const modelEl = $("#composer-model");
    if (modelEl) modelEl.textContent = modelName(model);
    const params = $("#composer-params");
    if (params) {
      const max = Number(state.chat.max_tokens) || 2048;
      params.textContent = "temp " + Number(state.chat.temperature).toFixed(2) + " · " + max + " tokens";
    }
  }
  App.updateComposer = updateComposer;

  /* --------------------------------------------------------------- render */
  function emptyChat() {
    return (
      '<div class="empty-chat">' +
      '<div class="hero-orb"><svg viewBox="0 0 32 32"><path d="M6 8l10 18L26 8h-6l-4 8-4-8z"/></svg></div>' +
      "<h2>What should we build?</h2>" +
      "<p>Chat with the model vLLM is serving. The same tunnel URL powers your coding agents at <code class=\"inline\">/v1</code>.</p>" +
      '<div class="suggests">' +
      '<button class="suggest" data-action="suggest" data-prompt="Skim this project and explain its architecture in a short, practical read."><b>Understand a codebase</b><span>Skim this project and explain its architecture.</span></button>' +
      '<button class="suggest" data-action="suggest" data-prompt="Write a FastAPI endpoint that accepts a file upload, validates the content type and streams the response. Include tests."><b>Write something real</b><span>A FastAPI upload endpoint with tests.</span></button>' +
      '<button class="suggest" data-action="suggest" data-prompt="You are a senior engineer. Review the last change for bugs, races and missing edge cases. Be specific and ruthless."><b>Review my work</b><span>A senior review of the last change.</span></button>' +
      '<button class="suggest" data-action="suggest" data-prompt="Explain how tensor parallelism splits a model across two T4 GPUs, and what that means for KV cache memory."><b>Learn the engine</b><span>How TP and KV cache share VRAM.</span></button>' +
      "</div></div>"
    );
  }

  function reasoningHTML(message) {
    if (!message.reasoning) return "";
    const open = !message.content ? " open" : "";
    return (
      '<details class="reasoning"' + open + "><summary>Reasoning</summary><div>" +
      esc(message.reasoning) +
      "</div></details>"
    );
  }

  function messageHTML(message, index, total) {
    if (message.role === "user") {
      return (
        '<div class="msg user"><div class="msg-avatar">You</div><div class="msg-main">' +
        '<div class="msg-head"><b>You</b><span>' + esc(clock(message.ts)) + "</span></div>" +
        '<div class="msg-text">' + md(message.content) + "</div></div></div>"
      );
    }
    if (message.role === "system") {
      return "";
    }

    let body = md(message.content || "");
    let typing = "";
    if (!message.content) {
      if (message.streaming) {
        typing = '<div class="typing"><i></i><i></i><i></i></div>';
      } else {
        typing = '<span class="muted small">No content.</span>';
      }
    }

    const usage = message.usage;
    const metaBits = [];
    if (usage && usage.completion_tokens) {
      metaBits.push(esc(tokens(usage.prompt_tokens)) + " in · " + esc(tokens(usage.completion_tokens)) + " out");
      if (message.rate) metaBits.push(esc(message.rate) + " tok/s");
    } else if (message.streaming) {
      metaBits.push("streaming…");
    }
    if (message.stopped) metaBits.push("stopped");
    if (message.model) metaBits.push(esc(message.model));

    const actions = [];
    if (message.content) {
      actions.push('<button class="msg-action" data-action="copy-msg" data-index="' + index + '">Copy</button>');
    }
    if (index === total - 1 && !message.streaming && !state.streaming) {
      actions.push('<button class="msg-action" data-action="regen">Regenerate</button>');
    }

    return (
      '<div class="msg assistant"><div class="msg-avatar">V</div><div class="msg-main">' +
      '<div class="msg-head"><b>' + esc(message.model || "assistant") + "</b><span>" + esc(clock(message.ts)) + "</span></div>" +
      reasoningHTML(message) +
      '<div class="msg-text">' + body + typing + "</div>" +
      '<div class="msg-meta">' + metaBits.map((b) => "<span>" + b + "</span>").join("") +
      (actions.length ? '<span class="spacer"></span>' + actions.join("") : "") +
      "</div></div></div>"
    );
  }

  function renderChat(options) {
    const box = $("#messages");
    if (!box) return;
    const opts = options || {};
    const convo = state.convos.find((c) => c.id === state.active);
    if (!convo || !convo.messages.length) {
      box.innerHTML = emptyChat();
      return;
    }
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 180;
    const total = convo.messages.length;
    const inner =
      '<div class="messages-inner">' +
      convo.messages.map((m, i) => messageHTML(m, i, total)).join("") +
      "</div>";
    box.innerHTML = inner;
    if (opts.scroll || nearBottom) box.scrollTop = box.scrollHeight;
  }
  App.renderChat = renderChat;

  function renderConvoList() {
    const list = $("#convos-list");
    if (!list) return;
    const items = state.convos.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0));
    if (!items.length) {
      list.innerHTML = '<p class="empty small" style="padding:18px 10px">No chats yet.</p>';
      return;
    }
    list.innerHTML = items
      .map((c) => {
        const last = c.messages[c.messages.length - 1];
        const meta = last ? (last.role === "assistant" ? "assistant" : "you") : "empty";
        return (
          '<div class="convo' + (c.id === state.active ? " active" : "") + '" data-action="open-convo" data-id="' + c.id + '">' +
          '<span class="convo-title">' + esc(c.title || "New chat") + "</span>" +
          '<span class="convo-meta">' + esc(meta) + (c.messages.length ? " · " + c.messages.length + " turn" + (c.messages.length === 1 ? "" : "s") : "") + "</span>" +
          '<button class="convo-del" data-action="del-convo" data-id="' + c.id + '" title="Delete chat" aria-label="Delete chat">×</button>' +
          "</div>"
        );
      })
      .join("");
  }
  App.renderConvoList = renderConvoList;

  /* ---------------------------------------------------------------- send */
  function paint() {
    const now = performance.now();
    if (now - painted < 55) return;
    painted = now;
    renderChat();
    renderConvoList();
  }

  async function readStream(response, onData) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true }).replace(/\r\n/g, "\n");
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        for (const line of chunk.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === "[DONE]") return;
          try {
            onData(JSON.parse(payload));
          } catch {
            /* ignore keepalives */
          }
        }
      }
    }
  }

  async function sendMessage(text, options) {
    const opts = options || {};
    const data = state.data;
    if (state.streaming) {
      toast("A reply is still streaming. Stop it first.", "err");
      return;
    }
    if (!data) {
      toast("The studio is not connected yet.", "err");
      return;
    }
    const engine = data.engine || {};
    if (engine.status !== "ready") {
      toast("Load a model first. Opening the Engine page.", "err");
      if (App.go) App.go("engine");
      return;
    }

    const convo = ensureConvo();
    let prompt = text;
    if (opts.regenerate) {
      while (convo.messages.length && convo.messages[convo.messages.length - 1].role === "assistant") {
        convo.messages.pop();
      }
      const lastUser = convo.messages.slice().reverse().find((m) => m.role === "user");
      if (!lastUser) {
        toast("There is nothing to regenerate yet.", "err");
        return;
      }
      prompt = lastUser.content;
    } else {
      prompt = String(text || "").trim();
      if (!prompt) return;
      convo.messages.push({ role: "user", content: prompt, ts: Date.now() });
      if (convo.messages.filter((m) => m.role === "user").length === 1) {
        convo.title = prompt.replace(/\s+/g, " ").slice(0, 48) || "New chat";
      }
    }

    const model = currentModel();
    const assistant = {
      role: "assistant",
      content: "",
      reasoning: "",
      model,
      ts: Date.now(),
      streaming: true,
    };
    convo.messages.push(assistant);
    convo.updated = Date.now();
    state.active = convo.id;
    saveConvos();
    renderChat({ scroll: true });
    renderConvoList();

    const history = [];
    if (state.chat.system && state.chat.system.trim()) {
      history.push({ role: "system", content: state.chat.system.trim() });
    }
    for (const message of convo.messages) {
      if (message.streaming) continue;
      if (message.role === "user" || message.role === "assistant" || message.role === "system") {
        if (message.content) history.push({ role: message.role, content: message.content });
      }
    }
    if (history.length > 41) history.splice(1, history.length - 41);

    const body = {
      model,
      messages: history,
      stream: true,
      temperature: Number(state.chat.temperature),
      top_p: Number(state.chat.top_p),
      max_tokens: Number(state.chat.max_tokens) || undefined,
      stream_options: { include_usage: true },
    };

    const controller = new AbortController();
    state.abort = controller;
    state.streaming = { id: convo.id, message: assistant };
    const sendBtn = $("#send-btn");
    const stopBtn = $("#stop-btn");
    if (sendBtn) sendBtn.disabled = true;
    if (stopBtn) stopBtn.classList.remove("hidden");

    const started = performance.now();
    try {
      const response = await fetch("/v1/chat/completions", {
        method: "POST",
        headers: Object.assign(
          { "Content-Type": "application/json" },
          App.keyHeaders(true)
        ),
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (response.status === 401) {
        App.showLock();
        throw new Error("The API key was rejected.");
      }
      if (!response.ok) {
        const raw = await response.text();
        let message = raw;
        try {
          const parsed = JSON.parse(raw);
          message = (parsed.error && parsed.error.message) || parsed.error || raw;
        } catch {
          /* keep raw */
        }
        throw new Error(typeof message === "string" ? message : "Request failed");
      }

      await readStream(response, (event) => {
        if (event.usage) {
          assistant.usage = {
            prompt_tokens: event.usage.prompt_tokens,
            completion_tokens: event.usage.completion_tokens,
            total_tokens: event.usage.total_tokens,
          };
        }
        const choice = event.choices && event.choices[0];
        if (!choice) {
          paint();
          return;
        }
        const delta = choice.delta || {};
        if (typeof delta.content === "string") {
          assistant.content += delta.content;
        }
        if (typeof delta.reasoning_content === "string") {
          assistant.reasoning += delta.reasoning_content;
        }
        if (typeof delta.reasoning === "string") {
          assistant.reasoning += delta.reasoning;
        }
        if (choice.finish_reason) assistant.finish = choice.finish_reason;
        paint();
      });
    } catch (error) {
      if (error.name === "AbortError") {
        assistant.stopped = true;
        if (!assistant.content) assistant.content = "_(stopped)_";
      } else {
        assistant.content =
          (assistant.content ? assistant.content + "\n\n" : "") +
          "**Request failed.**\n\n```text\n" + (error.message || error) + "\n```";
        toast(error.message || "Request failed", "err");
      }
    } finally {
      assistant.streaming = false;
      delete assistant.streaming;
      assistant.ts = assistant.ts || Date.now();
      const seconds = (performance.now() - started) / 1000;
      if (assistant.usage && assistant.usage.completion_tokens && seconds > 0.2) {
        assistant.rate = Math.round(assistant.usage.completion_tokens / seconds);
      }
      convo.updated = Date.now();
      state.streaming = null;
      state.abort = null;
      if (sendBtn) sendBtn.disabled = false;
      if (stopBtn) stopBtn.classList.add("hidden");
      saveConvos();
      renderChat();
      renderConvoList();
    }
  }
  App.sendMessage = sendMessage;

  /* -------------------------------------------------------------- actions */
  App.actions["new-chat"] = function () {
    const convo = { id: uid(), title: "New chat", messages: [], updated: Date.now() };
    state.convos.unshift(convo);
    state.active = convo.id;
    saveConvos();
    renderConvoList();
    renderChat();
    const prompt = $("#prompt");
    if (prompt) prompt.focus();
  };

  App.actions["open-convo"] = function (el) {
    const id = el.dataset.id;
    if (!state.convos.some((c) => c.id === id)) return;
    state.active = id;
    saveConvos();
    renderConvoList();
    renderChat({ scroll: true });
  };

  App.actions["del-convo"] = async function (el) {
    const id = el.dataset.id;
    const convo = state.convos.find((c) => c.id === id);
    if (!convo) return;
    const ok = await App.confirmDialog("Delete chat?", "This removes “" + (convo.title || "New chat") + "” from this browser.", "Delete");
    if (!ok) return;
    state.convos = state.convos.filter((c) => c.id !== id);
    if (state.active === id) state.active = state.convos[0] ? state.convos[0].id : null;
    saveConvos();
    renderConvoList();
    renderChat();
  };

  App.actions["stop-stream"] = function () {
    if (state.abort) {
      try {
        state.abort.abort();
      } catch {
        /* ignore */
      }
    }
  };

  App.actions["copy-msg"] = function (el) {
    const convo = state.convos.find((c) => c.id === state.active);
    if (!convo) return;
    const message = convo.messages[Number(el.dataset.index)];
    if (message) App.copyText(message.content || "");
  };

  App.actions.regen = function () {
    sendMessage("", { regenerate: true });
  };

  App.actions.suggest = function (el) {
    const text = el.dataset.prompt || "";
    const prompt = $("#prompt");
    if (prompt) {
      prompt.value = text;
      prompt.dispatchEvent(new Event("input"));
      prompt.focus();
    }
  };

  App.actions["copy-code"] = function (el) {
    const block = el.closest(".code-block");
    const code = block && block.querySelector("code");
    if (code) App.copyText(code.textContent || "");
  };

  App.actions["chat-export"] = function () {
    const convo = state.convos.find((c) => c.id === state.active);
    if (!convo || !convo.messages.length) {
      toast("This chat is empty.", "err");
      return;
    }
    const lines = [
      "# " + (convo.title || "StudioLLM chat"),
      "",
      "_Exported " + new Date().toLocaleString() + "_",
      "",
    ];
    for (const message of convo.messages) {
      if (!message.content) continue;
      lines.push(message.role === "user" ? "## You" : "## Assistant");
      lines.push("");
      lines.push(message.content);
      lines.push("");
      if (message.reasoning) {
        lines.push("<details><summary>Reasoning</summary>");
        lines.push("");
        lines.push(message.reasoning);
        lines.push("");
        lines.push("</details>");
        lines.push("");
      }
    }
    App.copyText(lines.join("\n"));
  };

  App.actions["chat-params"] = function () {
    const modal = App.openModal(
      '<div class="modal-head"><div><h3>Chat parameters</h3><p>Sampling applies to the next message.</p></div>' +
        '<button class="icon-btn" data-action="modal-close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
        '<div class="modal-body"><form id="params-form" class="stack">' +
        '<div class="form-grid">' +
        '<label class="field"><span>Temperature</span><input id="p-temp" type="number" min="0" max="2" step="0.05" value="' + Number(state.chat.temperature) + '"></label>' +
        '<label class="field"><span>Top P</span><input id="p-topp" type="number" min="0.05" max="1" step="0.05" value="' + Number(state.chat.top_p) + '"></label>' +
        '<label class="field"><span>Max tokens</span><input id="p-max" type="number" min="16" max="131072" step="1" value="' + Number(state.chat.max_tokens) + '"></label>' +
        '<label class="field"><span>System prompt</span><textarea id="p-system" rows="4" placeholder="Optional instructions for every turn...">' + esc(state.chat.system || "") + "</textarea></label>" +
        "</div></form></div>" +
        '<div class="modal-foot"><button class="btn ghost" data-action="modal-close">Cancel</button><button class="btn primary" id="p-save">Save</button></div>'
    );
    const save = modal.querySelector("#p-save");
    save.onclick = () => {
      state.chat.temperature = Math.min(2, Math.max(0, Number(modal.querySelector("#p-temp").value) || 0));
      state.chat.top_p = Math.min(1, Math.max(0.05, Number(modal.querySelector("#p-topp").value) || 0.95));
      state.chat.max_tokens = Math.min(131072, Math.max(16, Number(modal.querySelector("#p-max").value) || 2048));
      state.chat.system = modal.querySelector("#p-system").value || "";
      saveChatPrefs();
      updateComposer();
      App.closeModal();
      toast("Chat parameters saved.", "ok");
    };
  };

  App.actions["modal-close"] = function () {
    App.closeModal();
  };
})();
