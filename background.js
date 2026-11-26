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
const maxShortcuts = 8;
const idleDetachMs = 60000;
const idleCheckMs = 15000;
let settings = { ...defaultSettings };
let settingsReady = Promise.resolve();
let bridgeLoopRunning = false;
let bridgeConnected = false;
let lastContact = null;
const actionHistory = [];

function updateBadge() {
  if (!chrome.action || !chrome.action.setBadgeText) return;
  const cdpCount = typeof cdpSessions !== "undefined" ? cdpSessions.size : 0;
  if (cdpCount > 0) {
    chrome.action.setBadgeText({ text: "CDP" }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#FF7A00" }).catch(() => {});
    return;
  }
  if (bridgeConnected) {
    chrome.action.setBadgeText({ text: "ON" }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#16A34A" }).catch(() => {});
    return;
  }
  chrome.action.setBadgeText({ text: "" }).catch(() => {});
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
  const attachedTabIds = typeof cdpSessions !== "undefined" ? Array.from(cdpSessions.keys()) : [];
  for (const tabId of new Set([...tabsWithNotice, ...attachedTabIds])) {
    notifyWorking(tabId);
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
    const hostList = text.toLowerCase().split(/[\s,;]+/).filter(Boolean).join(", ");
    return hostList.length > 300 ? { error: "host-list-too-long" } : { value: hostList };
  }
  if (key === "shortcuts") return normalizeShortcuts(text);
  return { value: text.slice(0, 60) || defaultSettings[key] };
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

function urlMatchesHostList(url, hostList) {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch (error) {
    return false;
  }
  const patterns = String(hostList || "").split(",").map((pattern) => pattern.trim()).filter(Boolean);
  return patterns.some((pattern) => (
    pattern.startsWith("*.") ? host === pattern.slice(2) || host.endsWith(pattern.slice(1)) : host === pattern
  ));
}

function isProtectedUrl(url) {
  return urlMatchesHostList(url, settings.protectedHosts);
}

function isAutoLoginUrl(url) {
  return urlMatchesHostList(url, settings.autoLoginHosts);
}

async function saveSetting(key, value) {
  if (key === "reset") {
    await chrome.storage.local.set(defaultSettings);
    settings = { ...defaultSettings };
  } else {
    if (!Object.prototype.hasOwnProperty.call(defaultSettings, key)) {
      return { error: "unknown-setting", available: Object.keys(defaultSettings) };
    }
    const normalized = normalizeSetting(key, value);
    if (normalized.error) return { error: normalized.error };
    await chrome.storage.local.set({ [key]: normalized.value });
    settings = { ...settings, [key]: normalized.value };
  }
  await syncOpenGroups().catch(() => {});
  return { ok: true, settings };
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
    if (recording || now - (session.lastUsedAt || 0) < idleDetachMs) continue;
    await detachCdp(tabId).catch(() => {});
  }
}

setInterval(() => {
  detachIdleSessions().catch(() => {});
}, idleCheckMs);

function summarizeCommand(command) {
  if (!command) return "";
  if (Array.isArray(command.steps)) return command.steps.length + " passos";
  if (command.url) return String(command.url).replace(/^https?:\/\//, "").slice(0, 42);
  if (command.text) return String(command.text).slice(0, 42);
  if (command.option) return String(command.option).slice(0, 42);
  if (command.key) return "tecla " + command.key;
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
  const testGroups = allGroups.filter((g) => isTestGroup(g.title));
  let tabCount = 0;
  for (const group of testGroups) {
    const tabs = await chrome.tabs.query({ groupId: group.id });
    tabCount += tabs.length;
  }
  return {
    version: chrome.runtime.getManifest().version,
    bridgeConnected,
    lastContact,
    tabsInGroup: tabCount,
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
      return openInGroup(url, defaultGroupName, NaN, false, true);
    }
    return { error: "unknown-action" };
  };
  handlePopup().then(respond).catch((error) => {
    respond({ error: String(error && error.message ? error.message : error) });
  });
  return true;
});

chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (!sender.url || !sender.url.startsWith("http://127.0.0.1:3939/")) {
    respond({ error: "invalid-origin" });
    return;
  }
  handle(message).finally(syncWorkingNotice).then(respond).catch((error) => {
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
  await fetch(`${bridgeOrigin}/reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, response }),
    cache: "no-store"
  });
}

async function handleWithTimeout(command) {
  const longActions = { batch: 120000, "record-stop": 60000 };
  const defaultMs = (command && longActions[command.action]) || 25000;
  const limitMs = Math.max(2000, Number(command && command.timeoutMs) || defaultMs) - 500;
  await settingsReady;
  let timer;
  const timeoutResult = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ error: "timed-out-in-extension" }), limitMs);
  });
  try {
    return await Promise.race([handle(command), timeoutResult]);
  } finally {
    clearTimeout(timer);
  }
}

async function runBridgeLoop() {
  if (bridgeLoopRunning) return;
  bridgeLoopRunning = true;
  let consecutiveFailures = 0;
  try {
    while (true) {
      let item = null;
      try {
        const abortController = new AbortController();
        const pollTimer = setTimeout(() => abortController.abort(), 25000);
        const response = await fetch(`${bridgeOrigin}/poll`, {
          method: "POST",
          cache: "no-store",
          signal: abortController.signal
        }).finally(() => clearTimeout(pollTimer));
        if (!response.ok) {
          consecutiveFailures += 1;
          bridgeConnected = false;
          updateBadge();
          if (consecutiveFailures >= 5) break;
          await sleep(3000);
          continue;
        }
        consecutiveFailures = 0;
        bridgeConnected = true;
        lastContact = new Date().toISOString();
        updateBadge();
        item = await response.json();
      } catch (error) {
        consecutiveFailures += 1;
        bridgeConnected = false;
        updateBadge();
        if (consecutiveFailures >= 5) break;
        await sleep(3000);
        continue;
      }
      if (!item || item.noop || !item.id || !item.command) {
        continue;
      }
      let output;
      try {
        output = await handleWithTimeout(item.command);
      } catch (error) {
        output = { error: String(error && error.message ? error.message : error) };
      }
      recordHistory(item.command, output);
      updateBadge();
      syncWorkingNotice();
      try {
        await postReply(item.id, output);
      } catch (error) {}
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
