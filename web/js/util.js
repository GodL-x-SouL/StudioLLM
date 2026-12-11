/* StudioLLM - shared state, helpers, markdown, modals, lock screen. */
(function () {
  "use strict";

  const App = (window.Studio = {});
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const LS = {
    key: "studio.key.v1",
    convos: "studio.convos.v1",
    chat: "studio.chat.v1",
    theme: "studio.theme.v1",
    model: "studio.model.v1",
  };

  const queryKey = new URLSearchParams(window.location.search).get("key") || "";

  const state = (App.state = {
    data: null,
    view: "chat",
    key: queryKey || localStorage.getItem(LS.key) || "",
    convos: readJSON(LS.convos, []),
    active: null,
    chat: Object.assign(
      { temperature: 0.7, top_p: 0.95, max_tokens: 2048, system: "" },
      readJSON(LS.chat, {})
    ),
    streaming: null,
    abort: null,
    apiTab: "python",
    revealKey: false,
    modelsSig: "",
    engineModel: readJSON(LS.model, null),
    chatModel: readJSON(LS.model, null),
    fetching: false,
    offline: false,
    logs: { source: "engine", cursors: {}, miniCursor: 0, auto: true, busy: false },
  });

  if (queryKey) {
    try {
      localStorage.setItem(LS.key, queryKey);
      const clean = new URL(window.location.href);
      clean.searchParams.delete("key");
      window.history.replaceState(null, "", clean.pathname + clean.search + clean.hash);
    } catch {
      /* ignore private-mode history quirks */
    }
  }

  /* ------------------------------------------------------------- helpers -- */
  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* quota */
    }
  }
  const esc = (v) =>
    String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]));

  const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36);

  function bytes(n) {
    n = Number(n || 0);
    if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + " GB";
    if (n >= 1e6) return (n / 1e6).toFixed(1) + " MB";
    if (n >= 1e3) return (n / 1e3).toFixed(0) + " KB";
    return n + " B";
  }
  function rate(bps) {
    if (!bps) return "";
    return bytes(bps) + "/s";
  }
  function duration(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    if (!sec) return "";
    if (sec < 60) return sec + "s";
    if (sec < 3600) return Math.floor(sec / 60) + "m " + (sec % 60) + "s";
    return Math.floor(sec / 3600) + "h " + Math.floor((sec % 3600) / 60) + "m";
  }
  function ago(ts) {
    if (!ts) return "";
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 45) return "just now";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    if (s < 86400) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  }
  function clock(ts) {
    if (!ts) return "";
    const d = new Date(ts < 1e12 ? ts * 1000 : ts);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  function tokens(n) {
    n = Number(n || 0);
    if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
    return String(n);
  }
  const num = (v, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };

  /* -------------------------------------------------------------- toasts -- */
  function toast(message, kind) {
    const wrap = $("#toast-wrap");
    if (!wrap) return;
    const el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = String(message);
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(6px)";
      el.style.transition = "opacity .2s, transform .2s";
      setTimeout(() => el.remove(), 220);
    }, kind === "err" ? 5200 : 3200);
  }

  async function copyText(text) {
    const value = String(text == null ? "" : text);
    try {
      await navigator.clipboard.writeText(value);
      toast("Copied to clipboard.", "ok");
    } catch {
      const area = document.createElement("textarea");
      area.value = value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
        toast("Copied to clipboard.", "ok");
      } catch {
        toast("Copy failed. Select the text manually.", "err");
      }
      area.remove();
    }
  }

  /* -------------------------------------------------------------- modals -- */
  function openModal(html) {
    const root = $("#modal-root");
    root.innerHTML = '<div class="modal-scrim"><div class="modal">' + html + "</div></div>";
    const scrim = root.firstElementChild;
    scrim.addEventListener("mousedown", (event) => {
      if (event.target === scrim) closeModal();
    });
    enhanceSelects(root);
    const focusable = root.querySelector("input,select.native-select-hidden,textarea,button");
    setTimeout(() => focusable && focusable.focus(), 40);
    return root.querySelector(".modal");
  }
  function closeModal() {
    if (activeSelect && activeSelect.closest("#modal-root")) closeSelect();
    $("#modal-root").innerHTML = "";
  }
  function confirmDialog(title, message, label) {
    return new Promise((resolve) => {
      const modal = openModal(
        '<div class="modal-head"><div><h3>' + esc(title) + "</h3><p>" + esc(message) + "</p></div>" +
          '<button class="icon-btn" data-x aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
          '<div class="modal-body"></div>' +
          '<div class="modal-foot"><button class="btn ghost" data-x>Cancel</button>' +
          '<button class="btn danger" data-yes>' + esc(label || "Confirm") + "</button></div>"
      );
      const done = (value) => {
        closeModal();
        resolve(value);
      };
      $$("[data-x]", modal).forEach((b) => (b.onclick = () => done(false)));
      modal.querySelector("[data-yes]").onclick = () => done(true);
    });
  }

  /* --------------------------------------------------------- lock screen -- */
  function showLock() {
    const lock = $("#lock");
    if (lock) lock.classList.remove("hidden");
  }
  function hideLock() {
    const lock = $("#lock");
    if (lock) lock.classList.add("hidden");
    const error = $("#lock-error");
    if (error) error.textContent = "";
  }

  /* ---------------------------------------------------------- networking -- */
  function keyHeaders(v1) {
    const headers = {};
    if (state.key) {
      headers["X-Studio-Key"] = state.key;
      if (v1) headers["Authorization"] = "Bearer " + state.key;
    }
    return headers;
  }

  async function apiFetch(path, options) {
    const opts = Object.assign({}, options || {});
    const headers = Object.assign({}, opts.headers || {}, keyHeaders(false));
    if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    const response = await fetch(path, Object.assign({}, opts, { headers }));
    if (response.status === 401) {
      showLock();
      throw new Error("This studio is locked. Enter the access key.");
    }
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      let message = data && data.error;
      if (message && typeof message === "object") message = message.message || JSON.stringify(message);
      if (!message) message = response.statusText || "Request failed";
      throw new Error(String(message));
    }
    return data;
  }

  async function refresh(force) {
    if (state.fetching) return state.data;
    state.fetching = true;
    try {
      const response = await fetch("/api/state" + (force ? "?refresh=1" : ""), {
        headers: keyHeaders(false),
      });
      if (response.status === 401) {
        state.offline = false;
        showLock();
        return null;
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      state.data = await response.json();
      state.offline = false;
      hideLock();
      if (App.onState) App.onState(state.data);
      return state.data;
    } catch (error) {
      const wasOffline = state.offline;
      state.offline = true;
      if (!wasOffline && App.onOffline) App.onOffline(error);
      return null;
    } finally {
      state.fetching = false;
    }
  }

  /* -------------------------------------------------------------- theme --- */
  function applyTheme() {
    document.documentElement.dataset.theme = "dark";
    localStorage.setItem(LS.theme, "dark");
  }
  function toggleTheme() {
    applyTheme();
  }

  /* ----------------------------------------------- custom listbox selects -- */
  let activeSelect = null;
  let selectPopover = null;
  let highlightedOption = -1;

  function selectWrapper(select) {
    return select ? select.closest(".select") : null;
  }

  function selectTrigger(select) {
    const wrapper = selectWrapper(select);
    return wrapper ? wrapper.querySelector(".select-trigger") : null;
  }

  function selectedOption(select) {
    if (!select || !select.options || !select.options.length) return null;
    return select.options[select.selectedIndex >= 0 ? select.selectedIndex : 0] || null;
  }

  function refreshSelect(select) {
    if (!select || !select.dataset || select.dataset.customSelect !== "1") return;
    const wrapper = selectWrapper(select);
    const trigger = selectTrigger(select);
    if (!wrapper || !trigger) return;
    const selected = selectedOption(select);
    const valueEl = trigger.querySelector(".select-value");
    if (valueEl) valueEl.textContent = selected ? selected.textContent : select.dataset.placeholder || "Choose…";
    trigger.disabled = Boolean(select.disabled) || !select.options.length;
    trigger.title = selected ? selected.textContent : "";
    wrapper.classList.toggle("disabled", trigger.disabled);
    if (activeSelect === select && selectPopover && !selectPopover.hidden) renderSelectOptions(select);
  }

  function refreshSelects(root) {
    const scope = root || document;
    const list = scope.querySelectorAll ? Array.from(scope.querySelectorAll("select")) : [];
    for (const select of list) {
      enhanceSelect(select);
      refreshSelect(select);
    }
    if (activeSelect && !document.contains(activeSelect)) closeSelect();
  }

  function enhanceSelect(select) {
    if (!select || select.dataset.customSelect === "1") return;
    const parent = select.parentNode;
    if (!parent) return;
    const wrapper = document.createElement("div");
    wrapper.className = "select";
    parent.insertBefore(wrapper, select);
    wrapper.appendChild(select);
    select.classList.add("native-select-hidden");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    select.dataset.customSelect = "1";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "select-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    const label = select.closest("label");
    let name = select.getAttribute("aria-label") || select.name || select.id || "Choose option";
    if (label) {
      const span = label.querySelector("span");
      if (span && span.textContent.trim()) name = span.textContent.trim();
    }
    trigger.setAttribute("aria-label", name);
    trigger.innerHTML =
      '<span class="select-value"></span><span class="select-caret" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24"><path d="M5 9l7 7 7-7"/></svg></span>';
    wrapper.appendChild(trigger);
    refreshSelect(select);
  }

  function enhanceSelects(root) {
    const scope = root || document;
    const list = scope.querySelectorAll ? Array.from(scope.querySelectorAll("select")) : [];
    for (const select of list) enhanceSelect(select);
    refreshSelects(scope);
  }

  function getSelectPopover() {
    if (selectPopover) return selectPopover;
    selectPopover = document.createElement("div");
    selectPopover.className = "select-menu";
    selectPopover.setAttribute("role", "listbox");
    selectPopover.hidden = true;
    document.body.appendChild(selectPopover);
    return selectPopover;
  }

  function renderSelectOptions(select) {
    const popover = getSelectPopover();
    popover.innerHTML = "";
    const options = Array.from(select.options || []);
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      const button = document.createElement("button");
      button.type = "button";
      button.className =
        "select-option" +
        (option.selected ? " selected" : "") +
        (index === highlightedOption ? " highlighted" : "") +
        (option.disabled ? " disabled" : "");
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", option.selected ? "true" : "false");
      button.dataset.index = String(index);
      button.dataset.value = option.value;
      button.disabled = option.disabled;
      button.textContent = option.textContent;
      popover.appendChild(button);
    }
    if (activeSelect === select) positionSelectPopover();
  }

  function positionSelectPopover() {
    if (!activeSelect || !selectPopover || selectPopover.hidden) return;
    const trigger = selectTrigger(activeSelect);
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menu = selectPopover;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const width = Math.max(rect.width, 150);
    menu.style.width = Math.min(width, Math.max(150, viewportWidth - 16)) + "px";
    menu.style.left = "0px";
    menu.style.top = "0px";
    const menuRect = menu.getBoundingClientRect();
    const spaceBelow = viewportHeight - rect.bottom;
    const openUp = spaceBelow < Math.min(menuRect.height + 8, 240) && rect.top > spaceBelow;
    let left = rect.left;
    let top = rect.bottom + 4;
    if (openUp) top = rect.top - menuRect.height - 4;
    left = Math.max(8, Math.min(left, viewportWidth - menuRect.width - 8));
    top = Math.max(8, Math.min(top, viewportHeight - menuRect.height - 8));
    menu.style.left = left + "px";
    menu.style.top = top + "px";
  }

  function closeSelect(restoreFocus) {
    const previous = activeSelect;
    activeSelect = null;
    highlightedOption = -1;
    if (previous) {
      const wrapper = selectWrapper(previous);
      if (wrapper) wrapper.classList.remove("open");
      const trigger = selectTrigger(previous);
      if (trigger) trigger.setAttribute("aria-expanded", "false");
    }
    if (selectPopover) {
      selectPopover.hidden = true;
      selectPopover.innerHTML = "";
    }
    if (restoreFocus && previous && document.contains(previous)) {
      const trigger = selectTrigger(previous);
      if (trigger) trigger.focus();
    }
  }

  function openSelect(select) {
    if (!select || select.disabled || !select.options || !select.options.length) return;
    if (activeSelect === select) {
      closeSelect();
      return;
    }
    if (activeSelect) closeSelect();
    activeSelect = select;
    highlightedOption = select.selectedIndex >= 0 ? select.selectedIndex : 0;
    if (select.options[highlightedOption] && select.options[highlightedOption].disabled) {
      const enabled = Array.from(select.options).findIndex((option) => !option.disabled);
      highlightedOption = enabled >= 0 ? enabled : 0;
    }
    const wrapper = selectWrapper(select);
    if (wrapper) wrapper.classList.add("open");
    const trigger = selectTrigger(select);
    if (trigger) trigger.setAttribute("aria-expanded", "true");
    const popover = getSelectPopover();
    renderSelectOptions(select);
    popover.hidden = false;
    positionSelectPopover();
  }

  function chooseSelectOption(select, index) {
    if (!select || !select.options[index] || select.options[index].disabled) return;
    const changed = select.selectedIndex !== index;
    select.selectedIndex = index;
    refreshSelect(select);
    if (changed) select.dispatchEvent(new Event("change", { bubbles: true }));
    closeSelect(true);
  }

  function moveSelectHighlight(delta) {
    if (!activeSelect || !activeSelect.options.length) return;
    const options = Array.from(activeSelect.options);
    let next = highlightedOption;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next].disabled) break;
    }
    highlightedOption = next;
    renderSelectOptions(activeSelect);
    const el = selectPopover && selectPopover.querySelector('[data-index="' + highlightedOption + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
  }

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    const trigger = target.closest(".select-trigger");
    if (!trigger) {
      const label = target.closest("label");
      if (label && !target.closest(".select")) {
        const labelled = label.querySelector(".native-select-hidden") || (label.htmlFor && document.getElementById(label.htmlFor));
        if (labelled && labelled.dataset.customSelect === "1") {
          event.preventDefault();
          event.stopPropagation();
          openSelect(labelled);
          return;
        }
      }
    }
    if (trigger) {
      event.preventDefault();
      event.stopPropagation();
      const wrapper = trigger.closest(".select");
      const select = wrapper ? wrapper.querySelector(".native-select-hidden") : null;
      if (select) {
        if (activeSelect === select) closeSelect();
        else openSelect(select);
      }
      return;
    }
    const option = target.closest(".select-option");
    if (option && selectPopover && selectPopover.contains(option)) {
      event.preventDefault();
      event.stopPropagation();
      if (activeSelect && !option.disabled) chooseSelectOption(activeSelect, Number(option.dataset.index || 0));
      return;
    }
    const inside = activeSelect && ((selectWrapper(activeSelect) && selectWrapper(activeSelect).contains(target)) || (selectPopover && selectPopover.contains(target)));
    if (activeSelect && !inside) closeSelect();
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const trigger = target && target.closest ? target.closest(".select-trigger") : null;
    const triggerWrapper = trigger ? trigger.closest(".select") : null;
    const triggerSelect = triggerWrapper ? triggerWrapper.querySelector(".native-select-hidden") : null;
    if (!activeSelect && triggerSelect) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
        event.preventDefault();
        event.stopPropagation();
        openSelect(triggerSelect);
        if (event.key === "ArrowDown") moveSelectHighlight(1);
        if (event.key === "ArrowUp") moveSelectHighlight(-1);
        return;
      }
    }
    if (!activeSelect) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSelect(true);
      return;
    }
    if (event.key === "Tab") {
      closeSelect();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault(); event.stopPropagation(); moveSelectHighlight(1); return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault(); event.stopPropagation(); moveSelectHighlight(-1); return;
    }
    if (event.key === "Home") {
      event.preventDefault(); event.stopPropagation(); highlightedOption = 0; renderSelectOptions(activeSelect); return;
    }
    if (event.key === "End") {
      event.preventDefault(); event.stopPropagation(); highlightedOption = activeSelect.options.length - 1; renderSelectOptions(activeSelect); return;
    }
    if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
      event.preventDefault(); event.stopPropagation(); chooseSelectOption(activeSelect, highlightedOption); return;
    }
  });

  window.addEventListener("resize", () => activeSelect && positionSelectPopover());
  window.addEventListener("scroll", () => activeSelect && positionSelectPopover(), true);

  /* ------------------------------------------------------------ markdown -- */
  function inline(text) {
    const codes = [];
    let out = String(text).replace(/`([^`\n]+)`/g, (m, code) => {
      codes.push(code);
      return "\u0000I" + (codes.length - 1) + "\u0000";
    });
    out = out
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/(^|[^\w*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/~~([^~]+)~~/g, "<del>$1</del>")
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)<]+)\)/g,
        '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>'
      );
    out = out.replace(/\u0000I(\d+)\u0000/g, (m, i) => {
      return '<code class="inline">' + codes[Number(i)] + "</code>";
    });
    return out;
  }

  function codeBlock(block) {
    const label = block.lang || "text";
    return (
      '<div class="code-block"><div class="code-head"><span>' +
      esc(label) +
      '</span><button class="code-copy" data-action="copy-code">Copy</button></div>' +
      "<pre><code>" + block.code + "</code></pre></div>"
    );
  }

  function md(raw) {
    if (raw == null || raw === "") return "";
    let text = esc(raw);
    const blocks = [];
    const stash = (lang, code) => {
      blocks.push({ lang: String(lang || "").replace(/[^\w+-]/g, ""), code });
      return "\u0000C" + (blocks.length - 1) + "\u0000";
    };
    text = text.replace(/```[ \t]*([\w+-]*)[ \t]*\r?\n([\s\S]*?)```/g, (m, lang, code) => stash(lang, code));
    text = text.replace(/```[ \t]*([\w+-]*)[ \t]*\r?\n([\s\S]*)$/, (m, lang, code) => stash(lang, code));

    const lines = text.split(/\r?\n/);
    const out = [];
    let paragraph = [];
    let list = null;
    let quote = [];

    const flushParagraph = () => {
      if (paragraph.length) {
        out.push("<p>" + paragraph.map(inline).join("<br>") + "</p>");
        paragraph = [];
      }
    };
    const flushList = () => {
      if (list) {
        out.push("</" + list + ">");
        list = null;
      }
    };
    const flushQuote = () => {
      if (quote.length) {
        out.push("<blockquote>" + quote.map(inline).join("<br>") + "</blockquote>");
        quote = [];
      }
    };
    const flushAll = () => {
      flushParagraph();
      flushList();
      flushQuote();
    };

    for (const line of lines) {
      const codeMatch = line.match(/^\u0000C(\d+)\u0000$/);
      if (codeMatch) {
        flushAll();
        out.push(codeBlock(blocks[Number(codeMatch[1])]));
        continue;
      }
      if (!line.trim()) {
        flushAll();
        continue;
      }
      let match;
      if ((match = line.match(/^(#{1,6})\s+(.*)$/))) {
        flushAll();
        const level = match[1].length;
        out.push("<h" + level + ">" + inline(match[2]) + "</h" + level + ">");
        continue;
      }
      if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
        flushAll();
        out.push("<hr>");
        continue;
      }
      if ((match = line.match(/^&gt;\s?(.*)$/)) || (match = line.match(/^>\s?(.*)$/))) {
        flushParagraph();
        flushList();
        quote.push(match[1]);
        continue;
      }
      if ((match = line.match(/^[-*+]\s+(.*)$/))) {
        flushParagraph();
        flushQuote();
        if (list !== "ul") {
          flushList();
          out.push("<ul>");
          list = "ul";
        }
        out.push("<li>" + inline(match[1]) + "</li>");
        continue;
      }
      if ((match = line.match(/^\d+[.)]\s+(.*)$/))) {
        flushParagraph();
        flushQuote();
        if (list !== "ol") {
          flushList();
          out.push("<ol>");
          list = "ol";
        }
        out.push("<li>" + inline(match[1]) + "</li>");
        continue;
      }
      flushList();
      flushQuote();
      paragraph.push(line);
    }
    flushAll();
    return out.join("");
  }

  /* ---------------------------------------------------------- chat storage */
  function saveConvos() {
    if (state.convos.length > 40) state.convos = state.convos.slice(0, 40);
    writeJSON(LS.convos, state.convos);
  }
  function saveChatPrefs() {
    writeJSON(LS.chat, state.chat);
  }

  Object.assign(App, {
    $,
    $$,
    LS,
    esc,
    uid,
    bytes,
    rate,
    duration,
    ago,
    clock,
    tokens,
    num,
    toast,
    copyText,
    openModal,
    closeModal,
    confirmDialog,
    showLock,
    hideLock,
    keyHeaders,
    apiFetch,
    refresh,
    applyTheme,
    toggleTheme,
    refreshSelect,
    refreshSelects,
    enhanceSelects,
    md,
    saveConvos,
    saveChatPrefs,
    actions: {},
    boot: null,
  });

  /* ------------------------------------------------------------- wiring --- */
  enhanceSelects(document);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeModal();
      const nav = $("#nav");
      if (nav) nav.classList.remove("open");
      const scrim = $("#nav-scrim");
      if (scrim) scrim.classList.remove("show");
    }
  });

  document.addEventListener("submit", (event) => {
    if (event.target.id !== "lock-form") return;
    event.preventDefault();
    const input = $("#lock-key");
    const value = (input && input.value.trim()) || "";
    if (!value) {
      $("#lock-error").textContent = "Enter the key first.";
      return;
    }
    state.key = value;
    localStorage.setItem(LS.key, value);
    refresh(true).then((data) => {
      if (data) {
        toast("Studio unlocked.", "ok");
      } else {
        state.key = "";
        localStorage.removeItem(LS.key);
        showLock();
        const error = $("#lock-error");
        if (error) error.textContent = "That key was not accepted.";
        if (input) {
          input.value = "";
          input.focus();
        }
      }
    });
  });
})();
