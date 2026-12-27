const versionEl = document.getElementById("version");
const statusPillEl = document.getElementById("status-pill");
const statusTextEl = document.getElementById("status-text");
const tabCountEl = document.getElementById("tab-count");
const cdpCountEl = document.getElementById("cdp-count");
const lastSignalEl = document.getElementById("last-signal");
const historyListEl = document.getElementById("history-list");
const footerEl = document.getElementById("footer-note");
const btnFocus = document.getElementById("btn-focus");
const btnReconnect = document.getElementById("btn-reconnect");
const btnDetachCdp = document.getElementById("btn-detach-cdp");
const btnReset = document.getElementById("btn-reset");
const previewEl = document.getElementById("preview");
const previewTagEl = document.getElementById("preview-tag");
const swatchesEl = document.getElementById("swatches");
const colorInput = document.getElementById("setting-color");
const noticeTextInput = document.getElementById("setting-notice-text");
const protectedHostsInput = document.getElementById("setting-protected-hosts");
const autoLoginHostsInput = document.getElementById("setting-auto-login-hosts");
const shortcutsInput = document.getElementById("setting-shortcuts");
const shortcutsEl = document.getElementById("shortcuts");
const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
const editShortcuts = document.getElementById("btn-edit-shortcuts");
const colorValue = document.getElementById("color-value");
const timeFormat = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
let lastHistory;
let lastSettings;
let lastContact;
let refreshing = false;
let bridgeConnected;
let notificationTimer;
let invalidInput;
const switchInputs = {
  showCursor: document.getElementById("setting-cursor"),
  showLabels: document.getElementById("setting-labels"),
  showNotice: document.getElementById("setting-notice"),
  detachWhenIdle: document.getElementById("setting-idle-detach")
};
const colorPresets = [
  { name: "Terracota", value: "#C6613F" },
  { name: "Laranja", value: "#FF7A00" },
  { name: "Azul", value: "#0077CC" },
  { name: "Ciano", value: "#0891B2" },
  { name: "Verde", value: "#16A34A" },
  { name: "Roxo", value: "#7C3AED" },
  { name: "Rosa", value: "#DB2777" }
];

function selectTab(tab) {
  for (const button of tabs) {
    const selected = button === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.getElementById(button.getAttribute("aria-controls")).hidden = !selected;
  }
  tab.focus();
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (event) => {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectTab(tabs[(next + tabs.length) % tabs.length]);
  });
}

editShortcuts.addEventListener("click", () => {
  selectTab(document.getElementById("tab-preferences"));
  shortcutsInput.focus();
});

function notify(text, error = false) {
  clearTimeout(notificationTimer);
  if (invalidInput) {
    invalidInput.removeAttribute("aria-invalid");
    invalidInput.removeAttribute("aria-errormessage");
    invalidInput = null;
  }
  footerEl.textContent = text;
  footerEl.classList.toggle("error", error);
  if (!error && text !== "Ponte local") {
    notificationTimer = setTimeout(() => notify("Ponte local"), 4000);
  }
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return timeFormat.format(d);
}

function renderHistory(items) {
  const recent = Array.isArray(items) ? items.slice(-8) : [];
  const signature = JSON.stringify(recent);
  if (signature === lastHistory) return;
  lastHistory = signature;
  historyListEl.textContent = "";
  if (!recent.length) {
    const empty = document.createElement("li");
    empty.className = "history-empty";
    empty.textContent = "Nenhuma ação nesta sessão";
    historyListEl.appendChild(empty);
    return;
  }
  for (const item of recent.reverse()) {
    const li = document.createElement("li");
    li.className = "history-item";

    const info = document.createElement("div");
    info.className = "history-info";

    const action = document.createElement("span");
    action.className = "history-action";
    action.textContent = item.action || "ação";
    info.appendChild(action);

    if (item.summary) {
      const detail = document.createElement("span");
      detail.className = "history-detail";
      detail.textContent = item.summary;
      info.appendChild(detail);
    }

    const side = document.createElement("div");
    side.className = "history-side";

    const time = document.createElement("span");
    time.className = "history-time";
    time.textContent = formatTime(item.at);
    side.appendChild(time);

    const badge = document.createElement("span");
    badge.className = "badge " + (item.ok ? "ok" : "error");
    badge.textContent = item.ok ? "OK" : "ERRO";
    side.appendChild(badge);

    li.appendChild(info);
    li.appendChild(side);
    historyListEl.appendChild(li);
  }
}

function previewAccent(color) {
  previewEl.style.setProperty("--accent", color);
  colorValue.value = color.toUpperCase();
  for (const swatch of swatchesEl.children) {
    swatch.setAttribute("aria-pressed", String(swatch.dataset.color === color.toUpperCase()));
  }
}

function shortcutTag(url) {
  try {
    const host = new URL(url).hostname;
    if (host === "localhost" || host.startsWith("127.")) return { text: "LOCAL", kind: "local" };
    return { text: host.split(/[.-]/)[0].slice(0, 6).toUpperCase(), kind: "remote" };
  } catch (error) {
    return { text: "LINK", kind: "remote" };
  }
}

function renderShortcuts(text) {
  const signature = String(text || "");
  if (shortcutsEl.dataset.signature === signature) return;
  shortcutsEl.dataset.signature = signature;
  shortcutsEl.textContent = "";
  const items = signature.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.lastIndexOf("|");
    return { name: line.slice(0, separator).trim(), url: line.slice(separator + 1).trim() };
  });
  if (!items.length) {
    const empty = document.createElement("button");
    empty.type = "button";
    empty.className = "shortcuts-empty";
    empty.textContent = "Adicionar atalho";
    empty.addEventListener("click", () => editShortcuts.click());
    shortcutsEl.appendChild(empty);
  }
  editShortcuts.hidden = !items.length;
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "shortcut";
    const tag = shortcutTag(item.url);
    const tagEl = document.createElement("span");
    tagEl.className = "shortcut-tag " + tag.kind;
    tagEl.textContent = tag.text;
    const nameEl = document.createElement("span");
    nameEl.className = "shortcut-name";
    nameEl.textContent = item.name;
    button.append(tagEl, nameEl);
    button.addEventListener("click", async () => {
      notify("Abrindo atalho no grupo Ghostab...");
      await send({ action: "popup-open-shortcut", url: item.url });
      window.close();
    });
    shortcutsEl.appendChild(button);
  }
}

function applySettings(settings, force = false) {
  if (!settings) return;
  if (!force && lastSettings && Object.keys(settings).every((key) => lastSettings[key] === settings[key])) return;
  lastSettings = settings;
  previewAccent(settings.accentColor);
  colorInput.value = String(settings.accentColor).toLowerCase();
  if (document.activeElement !== noticeTextInput) noticeTextInput.value = settings.noticeText;
  if (document.activeElement !== protectedHostsInput) protectedHostsInput.value = settings.protectedHosts || "";
  if (document.activeElement !== autoLoginHostsInput) autoLoginHostsInput.value = settings.autoLoginHosts || "";
  if (document.activeElement !== shortcutsInput) shortcutsInput.value = settings.shortcuts || "";
  renderShortcuts(settings.shortcuts);
  previewTagEl.textContent = settings.noticeText;
  previewEl.dataset.cursor = settings.showCursor ? "on" : "off";
  previewEl.dataset.labels = settings.showLabels ? "on" : "off";
  previewEl.dataset.notice = settings.showNotice ? "on" : "off";
  for (const [key, input] of Object.entries(switchInputs)) {
    input.checked = Boolean(settings[key]);
  }
}

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function applyState(state) {
  if (!state || state.error) {
    notify("Não foi possível ler o estado da extensão.", true);
    return;
  }
  if (bridgeConnected !== state.bridgeConnected) {
    bridgeConnected = state.bridgeConnected;
    if (!footerEl.classList.contains("error")) notify("Ponte local");
  }
  if (state.version) setText(versionEl, "v" + state.version);
  setText(tabCountEl, String(state.tabsInGroup || 0));
  setText(cdpCountEl, String(state.cdpSessions || 0));
  const active = state.cdpSessions > 0;
  if (btnDetachCdp.disabled === active) btnDetachCdp.disabled = !active;

  const status = active ? "cdp" : state.bridgeConnected ? "connected" : "waiting";
  if (!statusPillEl.classList.contains(status)) statusPillEl.className = "pill " + status;
  setText(statusTextEl, active ? "CDP ativo" : state.bridgeConnected ? "Conectada" : "Aguardando ponte");
  if (lastContact !== state.lastContact) {
    lastContact = state.lastContact;
    setText(lastSignalEl, lastContact ? "Sinal às " + formatTime(lastContact) : "");
  }

  renderHistory(state.history || []);
  const editing = document.activeElement && document.activeElement.closest(".editable");
  if (!editing) applySettings(state.settings);
}

async function send(message) {
  return chrome.runtime.sendMessage(message);
}

async function saveSetting(key, value, input) {
  const result = await send({ action: "popup-set-setting", key, value });
  if (result && result.settings) applySettings(result.settings, true);
  notify(result?.ok ? "Preferência salva." : explainRefusal(result || {}), !result?.ok);
  if (input && !result?.ok) {
    invalidInput = input;
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-errormessage", footerEl.id);
  }
}

function explainRefusal({ error, value, url, max } = {}) {
  const reasons = {
    "invalid-host": "Site inválido: " + value + ". Use exemplo.com ou *.exemplo.com.",
    "host-list-too-long": "Lista longa demais: o limite é de " + max + " caracteres.",
    "invalid-shortcut-url": "Endereço inválido: " + url + ". Use http:// ou https://.",
    "too-many-shortcuts": "São no máximo " + max + " atalhos."
  };
  return (reasons[error] || "Não foi possível salvar a preferência.") + " Nada foi alterado.";
}

async function refresh() {
  if (refreshing || document.hidden) return;
  refreshing = true;
  try {
    const state = await send({ action: "popup-state" });
    applyState(state);
  } catch (error) {
    notify("Não foi possível ler o estado da extensão.", true);
  } finally {
    refreshing = false;
  }
}

for (const preset of colorPresets) {
  const swatch = document.createElement("button");
  swatch.type = "button";
  swatch.className = "swatch";
  swatch.title = preset.name;
  swatch.setAttribute("aria-label", preset.name);
  swatch.dataset.color = preset.value;
  swatch.style.background = preset.value;
  swatch.addEventListener("click", () => saveSetting("accentColor", preset.value));
  swatchesEl.appendChild(swatch);
}

for (const [key, input] of Object.entries(switchInputs)) {
  input.addEventListener("change", () => saveSetting(key, input.checked));
}

colorInput.addEventListener("input", () => previewAccent(colorInput.value));
colorInput.addEventListener("change", () => saveSetting("accentColor", colorInput.value));

noticeTextInput.addEventListener("input", () => {
  previewTagEl.textContent = noticeTextInput.value || noticeTextInput.placeholder;
});
noticeTextInput.addEventListener("change", () => saveSetting("noticeText", noticeTextInput.value));
for (const [key, input] of Object.entries({ protectedHosts: protectedHostsInput, autoLoginHosts: autoLoginHostsInput, shortcuts: shortcutsInput })) {
  input.addEventListener("change", () => saveSetting(key, input.value, input));
  input.addEventListener("input", () => {
    if (input === invalidInput) notify("Ponte local");
  });
}

btnReset.addEventListener("click", () => saveSetting("reset", true));

btnFocus.addEventListener("click", async () => {
  notify("Abrindo grupo Ghostab...");
  await send({ action: "popup-focus" });
  window.close();
});

btnReconnect.addEventListener("click", async () => {
  notify("Conectando à ponte local…");
  const state = await send({ action: "popup-reconnect" });
  applyState(state);
  notify(state && state.bridgeConnected
    ? "Ponte conectada."
    : "Ponte desligada. Inicie pelo terminal.");
});

btnDetachCdp.addEventListener("click", async () => {
  notify("Soltando sessões CDP...");
  const res = await send({ action: "popup-detach-all" });
  await refresh();
  notify("Sessões CDP soltas: " + (res && res.detachedCount ? res.detachedCount : 0) + ".");
});

refresh();
document.addEventListener("visibilitychange", refresh);
setInterval(refresh, 2000);
