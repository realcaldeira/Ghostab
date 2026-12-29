importScripts("cdp.js", "actions.js", "recorder.js", "accessibility.js");

const bridgeOrigin = "http://127.0.0.1:3939";
const bridgeAlarmName = "ghostab-bridge";
const historyLimit = 15;
const defaultSettings = {
  showCursor: true,
  showNotice: true,
  showLabels: true,
  detachWhenIdle: true,
  accentColor: "#C6613F",
  noticeText: "GHOSTAB trabalhando aqui",
  protectedHosts: "",
  autoLoginHosts: "",
  shortcuts: ""
};
const hostListKeys = new Set(["protectedHosts", "autoLoginHosts"]);
const maxHostListSize = 2000;
// O que se digita uma vez e protege ou agiliza o uso: restaurar o padrão não apaga.
const keptOnReset = ["protectedHosts", "autoLoginHosts", "shortcuts"];
const validHostname = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/;
const maxShortcuts = 8;
const batchTimeoutMs = 120000;
const idleDetachMs = 60000;
const idleCheckMs = 15000;
const laneGraceMs = 5000;
const reloadPollMs = 250;
const reloadPauseMs = 5000;
let settings = { ...defaultSettings };
let settingsReady = Promise.resolve();
let bridgeLoopRunning = false;
let bridgeConnected = false;
let lastContact = null;
const actionHistory = [];
let badgeText;

function updateBadge() {
  if (!chrome.action || !chrome.action.setBadgeText) return;
  const cdpCount = typeof cdpSessions !== "undefined" ? cdpSessions.size : 0;
  const text = cdpCount > 0 ? "CDP" : bridgeConnected ? "ON" : "";
  if (text === badgeText) return;
  badgeText = text;
  const retry = () => { badgeText = undefined; };
  chrome.action.setBadgeText({ text }).catch(retry);
  if (text) chrome.action.setBadgeBackgroundColor({ color: cdpCount > 0 ? "#FF7A00" : "#16A34A" }).catch(retry);
}

const tabsWithNotice = new Set();

function notifyWorking(tabId) {
  const working = typeof cdpSessions !== "undefined" && cdpSessions.has(tabId);
  if (working) {
    tabsWithNotice.add(tabId);
  } else {
    tabsWithNotice.delete(tabId);
  }
  chrome.tabs.sendMessage(tabId, { action: working ? "cursor-working" : "cursor-idle" }).catch(() => {});
}

function syncWorkingNotice() {
  if (typeof cdpSessions === "undefined") return;
  for (const tabId of tabsWithNotice) {
    if (!cdpSessions.has(tabId)) notifyWorking(tabId);
  }
  for (const tabId of cdpSessions.keys()) {
    if (!tabsWithNotice.has(tabId)) notifyWorking(tabId);
  }
}

globalThis.onCdpChange = () => {
  updateBadge();
  syncWorkingNotice();
};

async function loadSettings() {
  try {
    settings = { ...defaultSettings, ...(await chrome.storage.local.get(defaultSettings)) };
  } catch (error) {}
  return settings;
}

function normalizeSetting(key, value) {
  if (typeof defaultSettings[key] === "boolean") return { value: Boolean(value) };
  const text = String(value ?? "").trim();
  if (key === "accentColor") {
    const hex = text.startsWith("#") ? text : "#" + text;
    return /^#[0-9a-f]{6}$/i.test(hex) ? { value: hex.toUpperCase() } : { error: "invalid-color" };
  }
  if (hostListKeys.has(key)) {
    const typed = text.split(/[\s,;]+/).filter(Boolean);
    const hosts = typed.map(hostFromPattern);
    const invalidIndex = hosts.indexOf("");
    if (invalidIndex >= 0) return { error: "invalid-host", value: typed[invalidIndex], hint: "use exemplo.com ou *.exemplo.com" };
    const hostList = hosts.join(", ");
    return hostList.length > maxHostListSize ? { error: "host-list-too-long", max: maxHostListSize } : { value: hostList };
  }
  if (key === "shortcuts") return normalizeShortcuts(text);
  return { value: text.slice(0, 60) || defaultSettings[key] };
}

// Aceita "https://app.exemplo.com:8080/caminho" e devolve só o host; com a URL inteira a regra nunca casaria.
// Devolve vazio quando não sobra um host: uma regra que nunca casa daria uma falsa sensação de proteção.
function hostFromPattern(pattern) {
  const [, wildcard = "", rest] = pattern.trim().toLowerCase().match(/^(?:[a-z][a-z0-9+.-]*:\/+)?(?:[^@/]*@)?(\*\.)?(.*)$/);
  try {
    const hostname = new URL("http://" + rest).hostname.replace(/\.$/, "");
    return validHostname.test(hostname) ? wildcard + hostname : "";
  } catch (error) {
    return "";
  }
}

function parseShortcuts(text) {
  return String(text || "").split(/[\n;]+/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.lastIndexOf("|");
    const name = separator >= 0 ? line.slice(0, separator).trim() : "";
    const url = (separator >= 0 ? line.slice(separator + 1) : line).trim();
    return { name: (name || url.replace(/^https?:\/\//, "")).slice(0, 40), url };
  });
}

function normalizeShortcuts(text) {
  const items = parseShortcuts(text);
  if (items.length > maxShortcuts) return { error: "too-many-shortcuts", max: maxShortcuts };
  const invalid = items.find((item) => !/^https?:\/\/[^\s]+$/.test(item.url));
  if (invalid) return { error: "invalid-shortcut-url", url: invalid.url };
  return { value: items.map((item) => item.name + " | " + item.url).join("\n") };
}

// A lista como expressão regular, para valer igual aqui e dentro da página; vazia quando não há host nenhum.
// "*.exemplo.com" inclui o próprio exemplo.com, e o ponto final que uma URL pode ter não muda o host.
function hostListPattern(hostList) {
  const hosts = String(hostList || "").split(",").map(hostFromPattern).filter(Boolean)
    .map((host) => (host.startsWith("*.") ? "(?:.+\\.)?" : "") + host.replace("*.", "").replace(/[.[\]]/g, "\\$&"));
  return hosts.length ? "^(?:" + hosts.join("|") + ")\\.?$" : "";
}

function urlMatchesHostList(url, hostList) {
  const pattern = hostListPattern(hostList);
  try {
    return Boolean(pattern) && new RegExp(pattern).test(new URL(url).hostname);
  } catch (error) {
    return false;
  }
}

function protectedHostsPattern() {
  return hostListPattern(settings.protectedHosts);
}

function isProtectedUrl(url) {
  return urlMatchesHostList(url, settings.protectedHosts);
}

function isAutoLoginUrl(url) {
  return urlMatchesHostList(url, settings.autoLoginHosts);
}

async function saveSetting(key, value) {
  const previous = settings;
  if (key === "reset") {
    const kept = Object.fromEntries(keptOnReset.map((name) => [name, settings[name]]));
    settings = { ...defaultSettings, ...kept };
    await chrome.storage.local.set(settings);
  } else {
    if (!Object.prototype.hasOwnProperty.call(defaultSettings, key)) {
      return { error: "unknown-setting", available: Object.keys(defaultSettings) };
    }
    const normalized = normalizeSetting(key, value);
    if (normalized.error) return normalized;
    await chrome.storage.local.set({ [key]: normalized.value });
    settings = { ...settings, [key]: normalized.value };
  }
  const cursorKeys = ["showCursor", "showLabels", "showNotice", "accentColor", "noticeText"];
  if (cursorKeys.some((name) => previous[name] !== settings[name])) {
    await syncOpenGroups().catch(() => {});
  }
  return { ok: true, settings };
}

const inSavingOrder = createQueue();

// O que chega pela ponte só aumenta a lista de sites só de leitura: quem ela limita não pode afrouxá-la.
// Tirar um site é com o usuário, no popup.
function saveSettingFromCommand(key, value) {
  return inSavingOrder(() => (key === "protectedHosts" ? addProtectedHosts(value) : saveSetting(key, value)));
}

async function addProtectedHosts(value) {
  const added = normalizeSetting("protectedHosts", value);
  if (added.error) return added;
  if (!added.value) return { error: "popup-only", hint: "por comando só dá para acrescentar sites; para tirar, use o popup da extensão, em Preferências" };
  const hosts = [settings.protectedHosts, added.value].flatMap((list) => list.split(", ")).filter(Boolean);
  return saveSetting("protectedHosts", Array.from(new Set(hosts)).join(", "));
}

function cursorStyle() {
  const hex = settings.accentColor.slice(1);
  const channels = [0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16));
  return {
    color: channels.join(", "),
    tagColor: channels.map((channel) => Math.round(channel * 0.93)).join(", "),
    showNotice: settings.showNotice,
    showLabels: settings.showLabels,
    noticeText: settings.noticeText
  };
}

async function detachIdleSessions() {
  if (!settings.detachWhenIdle || typeof cdpSessions === "undefined") return;
  const now = Date.now();
  for (const [tabId, session] of Array.from(cdpSessions.entries())) {
    const recording = typeof isRecording === "function" && isRecording(tabId);
    if (recording || laneTails.has(tabId) || now - (session.lastUsedAt || 0) < idleDetachMs) continue;
    await detachCdp(tabId).catch(() => {});
  }
}

setInterval(() => {
  detachIdleSessions().catch(() => {});
}, idleCheckMs);

// Sem usuário, senha nem parâmetros: qualquer um dos três pode ser um segredo.
function describeUrl(url) {
  try {
    const { host, pathname } = new URL(url);
    return host + pathname;
  } catch (error) {
    return "endereço inválido";
  }
}

// Mostra Enter, Tab ou ctrl+a, e esconde o que digita um caractere: em sequência podem ser um PIN.
function describeKeys(keys) {
  return String(keys).split(/\s+/).map((key) => (/^(?:shift\+)?.$/iu.test(key) ? "•" : key)).join(" ");
}

function summarizeCommand(command) {
  if (!command) return "";
  if (Array.isArray(command.steps)) return command.steps.length + " passos";
  if (command.url) return describeUrl(command.url).slice(0, 42);
  if (command.action === "type") return String(command.text ?? command.value ?? "").length + " caracteres";
  if (command.text) return String(command.text).slice(0, 42);
  if (command.option) return String(command.option).slice(0, 42);
  if (command.action === "key" && command.key) return "tecla " + describeKeys(command.key);
  if (command.key) return String(command.key);
  if (command.file) return String(command.file).split(/[\\/]/).pop().slice(0, 42);
  if (command.filter) return "filtro " + command.filter;
  if (command.requestId) return "req " + command.requestId;
  return "";
}

function recordHistory(command, output) {
  const action = String((command && command.action) || "");
  if (!action || action === "ping" || action === "status") return;
  actionHistory.push({
    action,
    summary: summarizeCommand(command),
    ok: !(output && output.error),
    at: new Date().toISOString()
  });
  if (actionHistory.length > historyLimit) {
    actionHistory.shift();
  }
}

async function buildPopupState() {
  const allGroups = await chrome.tabGroups.query({});
  const groups = allGroups.filter((group) => isTestGroup(group.title));
  const groupIds = new Set(groups.map((group) => group.id));
  const tabs = groups.length ? await chrome.tabs.query(groups.length === 1 ? { groupId: groups[0].id } : {}) : [];
  return {
    version: chrome.runtime.getManifest().version,
    bridgeConnected,
    lastContact,
    tabsInGroup: tabs.filter((tab) => groupIds.has(tab.groupId)).length,
    cdpSessions: typeof cdpSessions !== "undefined" ? cdpSessions.size : 0,
    history: actionHistory.slice(),
    settings
  };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || typeof message.action !== "string" || !message.action.startsWith("popup-")) {
    return false;
  }
  const handlePopup = async () => {
    // Abrir o popup pode ter acordado a extensão agora, com as preferências ainda por ler.
    await settingsReady;
    if (message.action === "popup-state") {
      return buildPopupState();
    }
    if (message.action === "popup-focus") {
      return showDefaultGroup();
    }
    if (message.action === "popup-reconnect") {
      ensureBridgeLoop();
      await sleep(450);
      return buildPopupState();
    }
    if (message.action === "popup-detach-all") {
      const res = await detachAllCdp();
      updateBadge();
      return res;
    }
    if (message.action === "popup-set-setting") {
      return saveSetting(String(message.key || ""), message.value);
    }
    if (message.action === "popup-open-shortcut") {
      const url = String(message.url || "");
      if (!/^https?:\/\//.test(url)) return { error: "invalid-url" };
      return openInGroup(url, defaultGroupName, { focus: true });
    }
    return { error: "unknown-action" };
  };
  handlePopup().then(respond).catch((error) => {
    respond({ error: String(error && error.message ? error.message : error) });
  });
  return true;
});

function isTestableUrl(url) {
  if (!url) return false;
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") return false;
    if (parsedUrl.hostname === "127.0.0.1" && parsedUrl.port === "3939") return false;
    return true;
  } catch (error) {
    return false;
  }
}

async function isTabInTestGroup(tab) {
  if (!tab || !Number.isInteger(tab.groupId) || tab.groupId < 0) return false;
  try {
    const group = await chrome.tabGroups.get(tab.groupId);
    return isTestGroup(group.title);
  } catch (error) {
    return false;
  }
}

async function syncCursor(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (error) {
    return;
  }
  const inTestGroup = await isTabInTestGroup(tab);
  if (!settings.showCursor || !inTestGroup || !isTestableUrl(tab.url)) {
    chrome.tabs.sendMessage(tabId, { action: "cursor-remove" }).catch(() => {});
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["cursor.js"]
    });
    await chrome.tabs.sendMessage(tabId, { action: "cursor-style", style: cursorStyle() }).catch(() => {});
    notifyWorking(tabId);
  } catch (error) {}
}

async function syncOpenGroups() {
  const allGroups = await chrome.tabGroups.query({});
  const groups = allGroups.filter((g) => isTestGroup(g.title));
  for (const group of groups) {
    const tabs = await chrome.tabs.query({ groupId: group.id });
    for (const tab of tabs) syncCursor(tab.id);
  }
}

async function postReply(id, response) {
  const reply = await fetch(`${bridgeOrigin}/reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, response }),
    cache: "no-store"
  });
  if (!reply.ok) throw new Error("reply-refused-" + reply.status);
}

function commandLimitMs(item) {
  if (Number.isFinite(item.limitMs)) return item.limitMs;
  const longActions = { batch: batchTimeoutMs, "record-stop": 60000 };
  return Math.max(2000, Number(item.command.timeoutMs) || longActions[item.command.action] || 25000);
}

// Um comando por vez em cada aba; abas diferentes andam em paralelo.
const laneTails = new Map();

// turn resolve quando quem já estava na fila da aba termina; leave passa a vez ao próximo.
function enterLane(tabId) {
  const turn = laneTails.get(tabId);
  let leave;
  const left = new Promise((resolve) => { leave = resolve; });
  const tail = Promise.all([turn, left]).then(() => {
    if (laneTails.get(tabId) === tail) laneTails.delete(tabId);
  });
  laneTails.set(tabId, tail);
  return { turn, leave };
}

// As abas em que o comando vai agir. Fixa no comando a que ele não indicou: o grupo pode trocar de aba ativa na espera.
async function tabsUsedBy(command) {
  const steps = command.action === "batch" && Array.isArray(command.steps) ? command.steps.filter(Boolean) : [];
  const firstStep = steps.find((step) => !tablessActions.has(step.action));
  const tab = await targetTab(firstStep ? { groupName: command.groupName, tabId: command.tabId, ...firstStep } : command);
  if (tab && !(Number(command.tabId) > 0)) command.tabId = tab.id;
  const tabIds = [command, tab && { tabId: tab.id }, ...steps].map((user) => Number(user && user.tabId));
  return Array.from(new Set(tabIds.filter((tabId) => Number.isInteger(tabId) && tabId > 0)));
}

// O cliente pode desistir (Ctrl+C) enquanto o comando espera; a ponte sabe se alguém ainda aguarda a resposta.
async function isStillPending(id) {
  try {
    const response = await fetch(`${bridgeOrigin}/pending?id=${id}`, { method: "POST", cache: "no-store" });
    return response.ok ? (await response.json()).pending === true : true;
  } catch (error) {
    return false;
  }
}

async function runInTurn({ id, command }, deadline) {
  const ownTabIds = await tabsUsedBy(command);
  const lanes = ownTabIds.map(enterLane);
  const leaveLanes = () => lanes.forEach((lane) => lane.leave());
  const context = {
    deadline,
    expired: false,
    started: false,
    progress: {},
    isWanted: () => isStillPending(id),
    holdTab: (tabId) => {
      ownTabIds.push(tabId);
      lanes.push(enterLane(tabId));
    },
    isBusyElsewhere: (tabId) => laneTails.has(tabId) && !ownTabIds.includes(tabId)
  };
  const start = async () => {
    const turns = lanes.map((lane) => lane.turn).filter(Boolean);
    await Promise.all(turns);
    if (turns.length && !(await context.isWanted())) return { error: "client-gone", executed: false };
    if (context.expired || Date.now() >= deadline) return { error: "timed-out-in-extension", executed: false };
    context.started = true;
    return handle(command, context);
  };
  let timer;
  const expiry = new Promise((resolve) => {
    timer = setTimeout(() => {
      context.expired = true;
      // O que já começou ainda pode agir na aba: o próximo só entra quando ele parar, ou depois desta folga.
      setTimeout(leaveLanes, laneGraceMs);
      resolve({ error: "timed-out-in-extension", ...(context.started ? context.progress : { executed: false }) });
    }, Math.max(0, deadline - Date.now()));
  });
  const working = start().finally(() => {
    clearTimeout(timer);
    leaveLanes();
  });
  return Promise.race([working, expiry]);
}

function deadlineOf(item) {
  return Date.now() + commandLimitMs(item) - 500;
}

async function answerCommand(item, output) {
  recordHistory(item.command, output);
  await postReply(item.id, output).catch(() => postReply(item.id, {
    error: "reply-too-large-or-refused",
    hint: "use um arquivo .jpg, scale menor ou screenshot sem página inteira"
  })).catch(() => {});
}

// Os comandos que chegaram e ainda não foram respondidos, estejam ou não na fila de alguma aba.
let activeCommands = 0;

async function processCommand(item, deadline = deadlineOf(item)) {
  activeCommands += 1;
  try {
    await settingsReady;
    const output = await runInTurn(item, deadline).catch((error) => (
      { error: String(error && error.message ? error.message : error) }
    ));
    await answerCommand(item, output);
  } finally {
    activeCommands -= 1;
  }
}

// Recarregar derruba a extensão inteira. O reload espera os comandos em andamento, enquanto o laço segue atendendo os
// outros, e só roda entre duas buscas: um comando entregue a quem está saindo se perderia.
const waitingReloads = [];

// Diz se a extensão está para sair do ar.
async function settleReloads() {
  let isLeaving = false;
  for (const reload of waitingReloads.splice(0)) {
    if (Date.now() >= reload.deadline) {
      await answerCommand(reload.item, { error: "timed-out-in-extension", executed: false, busyTabs: Array.from(laneTails.keys()) });
      continue;
    }
    if (!(await isStillPending(reload.item.id))) continue;
    if (activeCommands > 0) {
      waitingReloads.push(reload);
      continue;
    }
    await processCommand(reload.item, reload.deadline);
    isLeaving = true;
  }
  return isLeaving;
}

function receiveCommand(item) {
  if (!item?.id || !item.command || item.noop) return;
  lastContact = new Date().toISOString();
  if (item.command.action === "reload") waitingReloads.push({ item, deadline: deadlineOf(item) });
  else processCommand(item);
}

async function readPoll(response) {
  if (response.headers?.get("content-type") !== "application/x-ndjson") {
    receiveCommand(await response.json());
    return;
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (line) receiveCommand(JSON.parse(line));
      }
    }
    if (buffer) throw new Error("incomplete-command");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function runBridgeLoop() {
  if (bridgeLoopRunning) return;
  bridgeLoopRunning = true;
  let consecutiveFailures = 0;
  try {
    while (true) {
      // O que chegar depois disso espera, na ponte, a extensão que vai entrar no lugar desta.
      if (await settleReloads()) await sleep(reloadPauseMs);
      const abortController = new AbortController();
      const pollTimer = setTimeout(() => abortController.abort(), 25000);
      try {
        const wait = waitingReloads.length ? "?wait=" + reloadPollMs : "?stream=1";
        const response = await fetch(`${bridgeOrigin}/poll${wait}`, {
          method: "POST",
          cache: "no-store",
          signal: abortController.signal
        });
        if (!response.ok) throw new Error("poll-refused-" + response.status);
        bridgeConnected = true;
        lastContact = new Date().toISOString();
        updateBadge();
        await readPoll(response);
        consecutiveFailures = 0;
      } catch (error) {
        consecutiveFailures += 1;
        bridgeConnected = false;
        updateBadge();
        if (consecutiveFailures >= 5) break;
        await sleep(3000);
      } finally {
        clearTimeout(pollTimer);
      }
    }
  } finally {
    bridgeLoopRunning = false;
    bridgeConnected = false;
    updateBadge();
  }
}

function ensureBridgeLoop() {
  runBridgeLoop().catch(() => {});
}

function registerBridgeAlarm() {
  if (!chrome.alarms) return;
  chrome.alarms.create(bridgeAlarmName, { periodInMinutes: 0.5 });
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === bridgeAlarmName) {
      ensureBridgeLoop();
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerBridgeAlarm();
  ensureBridgeLoop();
  syncOpenGroups().catch(() => {});
  updateBadge();
});

chrome.runtime.onStartup.addListener(() => {
  registerBridgeAlarm();
  ensureBridgeLoop();
  syncOpenGroups().catch(() => {});
  updateBadge();
});

chrome.tabs.onActivated.addListener(() => {
  ensureBridgeLoop();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  createdTabs.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "complete" || Object.prototype.hasOwnProperty.call(changeInfo, "groupId")) {
    syncCursor(tabId);
    ensureBridgeLoop();
  }
});

chrome.tabGroups.onUpdated.addListener((group) => {
  chrome.tabs.query({ groupId: group.id }).then((tabs) => {
    for (const tab of tabs) syncCursor(tab.id);
  }).catch(() => {});
});

registerBridgeAlarm();
ensureBridgeLoop();
settingsReady = loadSettings().catch(() => {});
settingsReady.then(() => syncOpenGroups()).catch(() => {});
updateBadge();
