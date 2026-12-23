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

function notify(text) {
  footerEl.textContent = text;
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function renderHistory(items) {
  historyListEl.textContent = "";
  if (!Array.isArray(items) || !items.length) {
    const empty = document.createElement("li");
    empty.className = "history-empty";
    empty.textContent = "Nenhuma ação executada nesta sessão.";
    historyListEl.appendChild(empty);
    return;
  }
  const recent = items.slice(-8).reverse();
  for (const item of recent) {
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
  document.documentElement.style.setProperty("--accent", color);
  for (const swatch of swatchesEl.children) {
    swatch.classList.toggle("selected", swatch.dataset.color.toLowerCase() === String(color).toLowerCase());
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
    const empty = document.createElement("p");
    empty.className = "shortcuts-empty";
    empty.textContent = "Nenhum atalho. Adicione em Preferências, um por linha: Nome | URL.";
    shortcutsEl.appendChild(empty);
    return;
  }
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

function applySettings(settings) {
  if (!settings) return;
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

function applyState(state) {
  if (!state) return;
  if (state.version) versionEl.textContent = "v" + state.version;
  tabCountEl.textContent = String(state.tabsInGroup || 0);
  cdpCountEl.textContent = String(state.cdpSessions || 0);
  btnDetachCdp.disabled = !(state.cdpSessions > 0);

  statusPillEl.classList.remove("connected", "cdp", "waiting");
  if (state.cdpSessions > 0) {
    statusPillEl.classList.add("cdp");
    statusTextEl.textContent = "CDP ativo";
  } else if (state.bridgeConnected) {
    statusPillEl.classList.add("connected");
    statusTextEl.textContent = "Conectada";
  } else {
    statusPillEl.classList.add("waiting");
    statusTextEl.textContent = "Aguardando ponte";
  }

  lastSignalEl.textContent = state.lastContact
    ? "último sinal " + formatTime(state.lastContact)
    : "sem atividade";

  renderHistory(state.history || []);
  const editing = document.activeElement && document.activeElement.closest(".editable");
  if (!editing) applySettings(state.settings);
}

async function send(message) {
  return chrome.runtime.sendMessage(message);
}

async function saveSetting(key, value) {
  const result = await send({ action: "popup-set-setting", key, value });
  if (result && result.settings) applySettings(result.settings);
  notify(result && result.ok ? "Preferência salva." : explainRefusal(result || {}));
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
  try {
    const state = await send({ action: "popup-state" });
    applyState(state);
  } catch (error) {
    notify("Não foi possível ler o estado da extensão.");
  }
}

for (const preset of colorPresets) {
  const swatch = document.createElement("button");
  swatch.type = "button";
  swatch.className = "swatch";
  swatch.title = preset.name;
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
protectedHostsInput.addEventListener("change", () => saveSetting("protectedHosts", protectedHostsInput.value));
autoLoginHostsInput.addEventListener("change", () => saveSetting("autoLoginHosts", autoLoginHostsInput.value));
shortcutsInput.addEventListener("change", () => saveSetting("shortcuts", shortcutsInput.value));

btnReset.addEventListener("click", () => saveSetting("reset", true));

btnFocus.addEventListener("click", async () => {
  notify("Abrindo grupo Ghostab...");
  await send({ action: "popup-focus" });
  window.close();
});

btnReconnect.addEventListener("click", async () => {
  notify("Tentando conectar na ponte 127.0.0.1:3939...");
  const state = await send({ action: "popup-reconnect" });
  applyState(state);
  notify(state && state.bridgeConnected
    ? "Ponte conectada em 127.0.0.1:3939."
    : "Ponte 3939 ainda desligada no terminal.");
});

btnDetachCdp.addEventListener("click", async () => {
  notify("Soltando sessões CDP...");
  const res = await send({ action: "popup-detach-all" });
  await refresh();
  notify("Sessões CDP soltas: " + (res && res.detachedCount ? res.detachedCount : 0) + ".");
});

refresh();
setInterval(refresh, 2000);
