const defaultGroupName = "Ghostab";
const groupColors = ["orange", "blue", "green", "purple", "cyan", "pink", "yellow", "red"];
const homeUrl = "http://localhost:3000";
const createdTabs = new Set();
const stabilityCheckMs = 40;
const maxStabilityChecks = 8;
const paintSettleLimitMs = 1500;

function isTestGroup(title) {
  const text = String(title || "");
  return text === defaultGroupName || text.startsWith(defaultGroupName + " ") || text.startsWith(defaultGroupName + "-");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasCdp() {
  return typeof ensureCdp === "function" && typeof chrome !== "undefined" && Boolean(chrome.debugger);
}

const actionsUsingRefs = new Set(["click", "hover", "fill", "type", "scroll", "form-input", "upload"]);

async function bindRefIfNeeded(message, action) {
  if (!message || !message.ref || !actionsUsingRefs.has(action) || typeof cdpBindRef !== "function") return null;
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const bound = await cdpBindRef(tab.id, message.ref).catch(() => false);
  return bound ? null : { error: "ref-not-found", ref: message.ref, tabId: tab.id };
}

const writeActions = new Set(["click", "type", "fill", "key", "select", "form-input", "upload", "drag", "js", "login"]);

async function checkProtectedHost(message, action) {
  if (!writeActions.has(action) || typeof isProtectedUrl !== "function") return null;
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab || !isProtectedUrl(tab.url)) return null;
  return {
    error: "host-protected",
    tabId: tab.id,
    host: new URL(tab.url).hostname,
    hint: "read-only host; see protectedHosts in settings"
  };
}

function setDialogPolicy(message) {
  const session = typeof cdpSessions !== "undefined" ? cdpSessions.get(Number(message && message.tabId)) : null;
  if (!session) return;
  session.dialogPolicy = message.onDialog === "accept" ? "accept" : "dismiss";
  session.dialogText = String(message.promptText || "");
}

function dialogsSince(result, startedAt) {
  const session = typeof cdpSessions !== "undefined" && result ? cdpSessions.get(result.tabId) : null;
  if (!session) return [];
  return session.dialogs.filter((dialog) => dialog.at >= startedAt);
}

async function handle(message) {
  const action = String((message && message.action) || "");
  const refProblem = await bindRefIfNeeded(message, action);
  if (refProblem) return refProblem;
  const hostProblem = await checkProtectedHost(message, action);
  if (hostProblem) return hostProblem;
  const startedAt = Date.now();
  setDialogPolicy(message);
  const result = await handleAction(message);
  const dialogs = dialogsSince(result, startedAt);
  if (dialogs.length) result.dialogs = dialogs.map(({ type, message: text, handled }) => ({ type, message: text, handled }));
  const recorderLoaded = typeof isRecording === "function";
  const shouldRecord = recorderLoaded && result && !result.error && Number.isInteger(result.tabId)
    && recordedActions.has(action) && isRecording(result.tabId);
  if (shouldRecord) {
    if (Number(result.durationMs) > 0) await sleep(Math.min(450, Number(result.durationMs) + 40));
    await captureRecordingFrame(result.tabId);
  }
  return result;
}

async function handleAction(message) {
  const action = String((message && message.action) || "");
  if (message) delete message.focus;
  if (action === "ping") {
    return {
      ok: true,
      version: chrome.runtime.getManifest().version,
      cdp: hasCdp()
    };
  }
  if (action === "groups") {
    const groups = await chrome.tabGroups.query({});
    return {
      groups: groups.map((group) => ({
        id: group.id,
        title: group.title,
        windowId: group.windowId,
        color: group.color
      }))
    };
  }
  if (action === "tabs") {
    return listTabs(message.groupName ? String(message.groupName) : "");
  }
  if (action === "show") {
    return showWindowGroups(Number(message.windowId), message.groupName ? String(message.groupName) : "");
  }
  if (action === "close-bridge") {
    await closeBridgeTabs();
    return { closed: true };
  }
  if (action === "open") {
    const url = String(message.url || "");
    if (!/^https?:\/\//.test(url)) {
      return { error: "invalid-url" };
    }
    const name = String(message.groupName || defaultGroupName).slice(0, 40);
    const result = await openInGroup(url, name, Number(message.tabId), message.cdp !== false, Boolean(message.focus));
    if (!result.error && message.waitForLoad) {
      await waitForTabLoad(result.tabId, Number(message.timeoutMs) || 15000, true);
      if (message.autoLogin !== false) {
        const login = await recoverLoginIfNeeded(result.tabId, url, Number(message.timeoutMs) || 15000);
        if (login) result.autoLoginResult = login;
      }
    }
    return result;
  }
  if (action === "navigate") {
    return navigateTab(message);
  }
  if (action === "wait") {
    return waitInTab(message);
  }
  if (action === "close") {
    return closeTab(Number(message.tabId));
  }
  if (action === "attach") {
    const tab = await resolveTab(message.tabId, message.groupName);
    if (!tab) return { error: "no-tab" };
    if (!hasCdp()) return { error: "cdp-unavailable" };
    await ensureCdp(tab.id);
    return { ok: true, tabId: tab.id, cdp: true };
  }
  if (action === "detach") {
    const tab = await resolveTab(message.tabId, message.groupName);
    if (!tab) return { error: "no-tab" };
    if (!hasCdp()) return { error: "cdp-unavailable" };
    return detachCdp(tab.id);
  }
  if (action === "detach-all") {
    if (!hasCdp()) return { error: "cdp-unavailable" };
    return detachAllCdp();
  }
  if (action === "wait-for-network") {
    const tab = await resolveTab(message.tabId, message.groupName);
    if (!tab) return { error: "no-tab" };
    if (!hasCdp()) return { error: "cdp-unavailable" };
    const res = await cdpWaitForNetworkIdle(tab.id, message.idleMs, message.timeoutMs);
    return { tabId: tab.id, ...res };
  }
  if (action === "select") {
    return selectAntdOption(message);
  }
  if (action === "toasts") {
    return readToastsInTab(message);
  }
  if (action === "read") {
    return readPage(message);
  }
  if (action === "click") {
    return clickElement(message);
  }
  if (action === "hover") {
    return hoverElement(message);
  }
  if (action === "drag") {
    return dragElement(message);
  }
  if (action === "login") {
    return ensureLogin(message);
  }
  if (action === "type") {
    return typeText(message);
  }
  if (action === "fill") {
    return fillField(message);
  }
  if (action === "key") {
    return pressKey(message);
  }
  if (action === "upload") {
    return uploadFiles(message);
  }
  if (action === "scroll") {
    return scrollPage(message);
  }
  if (action === "screenshot") {
    return screenshotTab(message);
  }
  if (action === "console") {
    return readConsoleInTab(message);
  }
  if (action === "network") {
    return readNetworkInTab(message);
  }
  if (action === "response-body") {
    return readResponseBodyInTab(message);
  }
  if (action === "batch") {
    return runBatch(message);
  }
  if (action === "js") {
    return runJsInTab(message);
  }
  if (action === "tree") {
    return readTreeInTab(message);
  }
  if (action === "find") {
    return findInTab(message);
  }
  if (action === "text") {
    return readTextInTab(message);
  }
  if (action === "form-input") {
    return setFieldValue(message);
  }
  if (action === "back" || action === "forward") {
    return navigateHistory(message, action);
  }
  if (action === "settings") {
    if (typeof saveSetting !== "function") return { error: "settings-unavailable" };
    if (message.key) return saveSetting(String(message.key), message.value);
    return { ok: true, settings: await loadSettings() };
  }
  if (action === "record-start" || action === "record-stop") {
    if (typeof startRecording !== "function") return { error: "recorder-unavailable" };
    const tab = await resolveTab(message.tabId, message.groupName);
    if (!tab) return { error: "no-tab" };
    return action === "record-start" ? startRecording(tab.id) : stopRecording(tab.id);
  }
  if (action === "reload") {
    const inExtensionPage = typeof window !== "undefined";
    if (inExtensionPage) {
      chrome.runtime.reload();
    } else {
      setTimeout(() => chrome.runtime.reload(), 200);
    }
    return { ok: true, reloading: true };
  }
  return { error: "unknown-action" };
}

async function listTabs(groupName) {
  const allGroups = await chrome.tabGroups.query({});
  const testGroups = allGroups.filter((g) => (groupName ? g.title === groupName : isTestGroup(g.title)));
  const groupIds = new Set(testGroups.map((g) => g.id));
  const titleByGroupId = new Map(allGroups.map((g) => [g.id, g.title || ""]));
  const tabs = await chrome.tabs.query({});
  return {
    tabs: tabs.map((tab) => ({
      tabId: tab.id,
      windowId: tab.windowId,
      title: tab.title || "",
      url: tab.url || "",
      active: Boolean(tab.active),
      groupId: tab.groupId,
      groupTitle: titleByGroupId.get(tab.groupId) || "",
      inTestGroup: groupIds.has(tab.groupId),
      createdByBridge: createdTabs.has(tab.id),
      cdpAttached: typeof cdpSessions !== "undefined" && cdpSessions.has(tab.id)
    }))
  };
}

async function showWindowGroups(windowId, name) {
  if (!Number.isInteger(windowId) || windowId <= 0) {
    return { error: "invalid-window" };
  }
  const all = await chrome.tabGroups.query({ windowId: windowId });
  const windowGroups = all.filter((g) => (name ? g.title === name : isTestGroup(g.title)));
  for (const group of windowGroups) {
    await chrome.tabGroups.update(group.id, { collapsed: false });
  }
  return {
    windowId,
    groups: windowGroups.map((group) => ({
      id: group.id,
      title: group.title,
      color: group.color
    }))
  };
}

async function getExistingTab(tabId) {
  if (!Number.isInteger(tabId) || tabId <= 0) return null;
  try {
    return await chrome.tabs.get(tabId);
  } catch (error) {
    return null;
  }
}

async function resolveTab(tabId, groupName) {
  const requestedId = Number(tabId);
  if (Number.isInteger(requestedId) && requestedId > 0) return getExistingTab(requestedId);
  let group = groupName ? await findGroup(groupName, null) : await findGroup(defaultGroupName, null);
  if (!group && !groupName) {
    const all = await chrome.tabGroups.query({});
    const testGroups = all.filter((g) => isTestGroup(g.title));
    group = testGroups[testGroups.length - 1] || null;
  }
  if (!group) return null;
  const tabs = await chrome.tabs.query({ groupId: group.id });
  if (!tabs.length) return null;
  return tabs.find((a) => a.active) || tabs[tabs.length - 1];
}

async function findGroup(name, preferredWindowId) {
  if (preferredWindowId) {
    const inWindow = await chrome.tabGroups.query({ windowId: preferredWindowId, title: name });
    if (inWindow.length) return inWindow[0];
  }
  const all = await chrome.tabGroups.query({ title: name });
  return all[0] || null;
}

async function pickGroupColor(windowId, name) {
  if (name === defaultGroupName) return "orange";
  const existingGroups = await chrome.tabGroups.query({ windowId });
  const usedColors = new Set(existingGroups.map((g) => g.color));
  const freeColor = groupColors.find((color) => !usedColors.has(color));
  return freeColor || groupColors[existingGroups.length % groupColors.length];
}

async function addToGroup(tab, name, existingGroup) {
  const sameWindowGroup = Boolean(existingGroup && existingGroup.windowId === tab.windowId);
  const color = sameWindowGroup && existingGroup.color
    ? existingGroup.color
    : await pickGroupColor(tab.windowId, name);
  const groupId = sameWindowGroup
    ? (tab.groupId === existingGroup.id
      ? existingGroup.id
      : await chrome.tabs.group({ tabIds: [tab.id], groupId: existingGroup.id }))
    : await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(groupId, { title: name, color: color, collapsed: false });
  return groupId;
}

async function findOpenWindow() {
  try {
    const lastItem = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (lastItem && lastItem.id && lastItem.state !== "minimized") {
      return lastItem.id;
    }
  } catch (error) {}
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  if (!windows.length) return null;
  const focusedWindow = windows.find((j) => j.focused);
  if (focusedWindow) return focusedWindow.id;
  const isVisible = windows.find((j) => j.state !== "minimized");
  return (isVisible || windows[0]).id;
}

async function tryCdp(message, run) {
  if (!hasCdp() || message.cdp === false) return null;
  try {
    return await run();
  } catch (error) {
    return null;
  }
}

async function waitForCursor(message, durationMs) {
  if (message.waitForCursor !== true) return;
  await sleep(Math.max(80, (durationMs || 280) + 30));
}

function clickOptions(message) {
  const isRightButton = message.button === "right";
  return {
    button: isRightButton ? "right" : "left",
    clickCount: message.tripleClick ? 3 : (message.doubleClick ? 2 : Number(message.clickCount) || 1),
    modifiers: sumModifiers(message.modifierKeys)
  };
}

function screenshotOptions(message) {
  const wantsJpeg = message.format === "jpeg" || /\.jpe?g$/i.test(String(message.file || ""));
  const hasRegion = Array.isArray(message.region) && message.region.length === 4;
  return {
    format: wantsJpeg ? "jpeg" : "png",
    quality: Number(message.quality) || 0.8,
    scale: Number(message.scale) || 1,
    region: hasRegion ? message.region.map(Number) : null,
    nativeResolution: Boolean(message.nativeResolution)
  };
}

async function focusIfRequested(tab, focus) {
  if (!tab || !focus) return;
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

async function openInGroup(url, name, tabId, attachCdp, focus = false) {
  const reused = await getExistingTab(tabId);
  if (reused) {
    if (attachCdp && hasCdp()) {
      await ensureCdp(reused.id).catch(() => {});
    }
    const updateProps = focus ? { url: url, active: true } : { url: url };
    const tab = await chrome.tabs.update(reused.id, updateProps);
    if (focus) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    const groupId = await addToGroup(tab, name, await findGroup(name, tab.windowId));
    return { windowId: tab.windowId, tabId: tab.id, groupId, title: name, url, reused: true };
  }
  const existingGroup = await findGroup(name, null);
  const targetWindowId = existingGroup ? existingGroup.windowId : await findOpenWindow();
  if (targetWindowId) {
    const groupInWindow = existingGroup && existingGroup.windowId === targetWindowId
      ? existingGroup
      : await findGroup(name, targetWindowId);
    const tab = await chrome.tabs.create({
      url: url,
      windowId: targetWindowId,
      active: Boolean(focus)
    });
    createdTabs.add(tab.id);
    const groupId = await addToGroup(tab, name, groupInWindow);
    if (attachCdp && hasCdp()) {
      await ensureCdp(tab.id).catch(() => {});
    }
    if (focus) {
      await chrome.windows.update(targetWindowId, { focused: true });
    }
    return { windowId: targetWindowId, tabId: tab.id, groupId, title: name, url, reused: false };
  }
  const newWindow = await chrome.windows.create({
    url: url,
    focused: Boolean(focus),
    type: "normal"
  });
  const tab = newWindow && newWindow.tabs && newWindow.tabs[0] ? newWindow.tabs[0] : null;
  if (!newWindow || !tab) {
    return { error: "no-window" };
  }
  createdTabs.add(tab.id);
  const groupId = await addToGroup(tab, name, null);
  if (attachCdp && hasCdp()) {
    await ensureCdp(tab.id).catch(() => {});
  }
  return { windowId: newWindow.id, tabId: tab.id, groupId, title: name, url, reused: false };
}

async function waitForTabLoad(tabId, timeoutMs, afterNavigation) {
  const start = Date.now();
  let sawLoading = !afterNavigation;
  while (Date.now() - start < timeoutMs) {
    const tab = await getExistingTab(tabId);
    if (!tab) return false;
    if (tab.status === "loading") {
      sawLoading = true;
    } else if (sawLoading || Date.now() - start >= 400) {
      return true;
    }
    await sleep(25);
  }
  return false;
}

async function navigateTab(message) {
  const url = String(message.url || "");
  if (!/^https?:\/\//.test(url)) {
    return { error: "invalid-url" };
  }
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (message.cdp !== false && hasCdp()) {
    await ensureCdp(tab.id).catch(() => {});
  }
  const updateProps = message.focus ? { url: url, active: true } : { url: url };
  await chrome.tabs.update(tab.id, updateProps);
  if (message.focus) {
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  let autoLoginResult = null;
  if (message.waitForLoad !== false) {
    await waitForTabLoad(tab.id, Number(message.timeoutMs) || 15000, true);
    if (message.autoLogin !== false) {
      autoLoginResult = await recoverLoginIfNeeded(tab.id, url, Number(message.timeoutMs) || 15000);
    }
  }
  const updatedTab = await getExistingTab(tab.id);
  const output = {
    tabId: tab.id,
    windowId: tab.windowId,
    url: updatedTab ? updatedTab.url : url,
    title: updatedTab ? updatedTab.title : ""
  };
  if (autoLoginResult) output.autoLoginResult = autoLoginResult;
  return output;
}

async function recoverLoginIfNeeded(tabId, targetUrl, timeoutMs) {
  if (/\/login\b/i.test(String(targetUrl || ""))) return null;
  if (typeof isAutoLoginUrl !== "function" || !isAutoLoginUrl(targetUrl)) return null;
  if (typeof isProtectedUrl === "function" && isProtectedUrl(targetUrl)) return null;
  const settled = hasCdp() && await cdpWaitForNetworkIdle(tabId, 400, 6000).catch(() => null);
  if (!settled) await sleep(600);
  const loginResult = await ensureLogin({ tabId, attempts: 2 });
  if (!loginResult || loginResult.alreadyLoggedIn) return null;
  if (!loginResult.ok) return { ok: false, error: loginResult.error || "login-not-completed", attempts: loginResult.attempts };
  const current = await getExistingTab(tabId);
  if (current && current.url !== targetUrl && /^https?:\/\//.test(targetUrl)) {
    await chrome.tabs.update(tabId, { url: targetUrl });
    await waitForTabLoad(tabId, timeoutMs || 15000, true);
  }
  return { ok: true, reloggedIn: true, attempts: loginResult.attempts };
}

async function canCloseTab(tab) {
  if (createdTabs.has(tab.id)) return true;
  if (!Number.isInteger(tab.groupId) || tab.groupId < 0) return false;
  try {
    const group = await chrome.tabGroups.get(tab.groupId);
    return isTestGroup(group.title);
  } catch (error) {
    return false;
  }
}

async function closeTab(tabId) {
  if (!Number.isInteger(tabId) || tabId <= 0) return { error: "invalid-tab" };
  const tab = await getExistingTab(tabId);
  if (!tab) {
    createdTabs.delete(tabId);
    return { closed: false, reason: "already-closed" };
  }
  if (!(await canCloseTab(tab))) return { error: "tab-not-created-by-bridge" };
  const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });
  if (windowTabs.length <= 1) return { error: "last-tab-in-window" };
  if (hasCdp()) {
    await detachCdp(tabId).catch(() => {});
  }
  await chrome.tabs.remove(tabId);
  createdTabs.delete(tabId);
  return { closed: true, tabId };
}

async function runInTab(tabId, func, args, world) {
  const results = await chrome.scripting.executeScript({
    target: { tabId: tabId },
    world: world || "MAIN",
    func,
    args: args || []
  });
  return results && results[0] ? results[0].result : null;
}

async function showCursorLabel(tabId, prefix, typedText) {
  await runInTab(
    tabId,
    (labelPrefix, text) => {
      const active = document.activeElement;
      const isPassword = Boolean(active && active.type === "password");
      const preview = text ? (isPassword ? "•".repeat(Math.min(8, text.length)) : text.slice(0, 24)) : "";
      document.dispatchEvent(new CustomEvent("ghostab-cursor-label", {
        bubbles: true,
        detail: { label: preview ? labelPrefix + " · " + preview : labelPrefix }
      }));
    },
    [prefix, typedText || ""]
  ).catch(() => {});
}

async function locateAndAnimate(tabId, message, animateClick, actionLabel) {
  if (typeof message.x === "number" && typeof message.y === "number") {
    const x = message.x;
    const y = message.y;
    const info = await runInTab(
      tabId,
      (px, py, withClick, label) => {
        document.dispatchEvent(new CustomEvent("ghostab-mouse", {
          bubbles: true,
          detail: { x: px, y: py, withClick, label }
        }));
        const host = document.getElementById("ghostab-cursor");
        const durationMs = host && host.dataset.durationMs !== undefined ? Number(host.dataset.durationMs) : 280;
        const originX = host && host.dataset.originX !== undefined ? Number(host.dataset.originX) : NaN;
        const originY = host && host.dataset.originY !== undefined ? Number(host.dataset.originY) : NaN;
        return { durationMs, originX, originY };
      },
      [x, y, Boolean(animateClick), actionLabel || ""]
    ).catch(() => ({ durationMs: 280, originX: NaN, originY: NaN }));
    return {
      ok: true,
      x: Math.round(x),
      y: Math.round(y),
      text: "",
      tag: "",
      durationMs: info && Number.isFinite(info.durationMs) ? info.durationMs : 280,
      originX: info ? info.originX : NaN,
      originY: info ? info.originY : NaN
    };
  }
  const locateInPage = (rectSeen, acceptMoving) => runInTab(
    tabId,
    (selector, text, index, withClick, prefix, ref, previousRect, stillMovingIsFine) => {
      const isVisible = (el) => {
        const computedStyle = window.getComputedStyle(el);
        if (computedStyle.display === "none" || computedStyle.visibility === "hidden" || computedStyle.opacity === "0") return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const fold = (s) => clean(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
      const interactiveSelector = 'a, button, input, select, textarea, summary, [role="button"], [role="link"], [role="option"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [tabindex]:not([tabindex="-1"])';
      let matchList = [];
      const byRef = ref && window.__ghostabPage ? window.__ghostabPage.byRef(ref) : null;
      if (ref && !byRef) return { error: "ref-not-found" };
      if (byRef) {
        matchList = [byRef];
      } else if (selector) {
        matchList = Array.from(document.querySelectorAll(selector)).filter(isVisible);
      } else if (text) {
        const wanted = fold(text);
        const candidates = Array.from(
          document.querySelectorAll('button, a, [role="button"], [role="option"], [role="menuitem"], [role="tab"], input[type="submit"], input[type="button"], label, span, div, li, td, th, p, h1, h2, h3, h4')
        ).filter(isVisible);
        const ranked = [];
        for (const candidate of candidates) {
          const content = fold(candidate.innerText || candidate.value || candidate.getAttribute("aria-label") || candidate.getAttribute("title"));
          if (!content || !content.includes(wanted)) continue;
          const rect = candidate.getBoundingClientRect();
          ranked.push({
            el: candidate,
            exact: content === wanted ? 1 : 0,
            interactive: candidate.closest(interactiveSelector) ? 1 : 0,
            inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth ? 1 : 0,
            area: rect.width * rect.height
          });
        }
        ranked.sort((a, b) => (b.exact - a.exact) || (b.interactive - a.interactive) || (b.inViewport - a.inViewport) || (a.area - b.area));
        matchList = ranked.map((item) => item.el);
      }
      if (!matchList.length) return { error: "element-not-found" };
      const idx = Number.isInteger(index) && index >= 0 && index < matchList.length ? index : 0;
      const el = matchList[idx];
      const rectBefore = el.getBoundingClientRect();
      const offscreen = rectBefore.top < 24 || rectBefore.bottom > window.innerHeight - 24 || rectBefore.left < 0 || rectBefore.right > window.innerWidth;
      if (offscreen) {
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      }
      const r = el.getBoundingClientRect();
      const currentRect = [r.left, r.top, r.width, r.height];
      const geometryProperties = ["transform", "translate", "scale", "rotate", "left", "top", "right", "bottom", "width", "height", "margin", "inset"];
      const changesGeometry = (animation) => {
        if (animation.playState !== "running") return false;
        const firstKeyframe = animation.effect && animation.effect.getKeyframes ? animation.effect.getKeyframes()[0] : null;
        const names = animation.transitionProperty ? [animation.transitionProperty] : Object.keys(firstKeyframe || {});
        return names.some((name) => geometryProperties.some((property) => name.toLowerCase().startsWith(property)));
      };
      let animating = false;
      for (let node = el; node && node.getAnimations && !animating; node = node.parentElement) {
        animating = node.getAnimations().some(changesGeometry);
      }
      const settled = !animating && Array.isArray(previousRect) && currentRect.every((value, i) => Math.abs(value - previousRect[i]) < 1);
      if (!settled && !stillMovingIsFine) return { settling: true, rect: currentRect };
      if (r.width <= 0 || r.height <= 0) return { error: "element-not-visible" };
      const elementName = clean(el.innerText || el.value || el.getAttribute("aria-label"));
      const hitsTarget = (px, py) => {
        const hit = document.elementFromPoint(px, py);
        if (!hit) return false;
        if (hit === el || el.contains(hit)) return true;
        if (hit !== document.body && hit !== document.documentElement && hit.contains(el)) return true;
        return Boolean(el.labels && Array.from(el.labels).some((labelEl) => labelEl === hit || labelEl.contains(hit)));
      };
      const probes = [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.2, 0.2], [0.8, 0.8], [0.2, 0.8], [0.8, 0.2]];
      let point = null;
      for (const [fractionX, fractionY] of probes) {
        const px = r.left + r.width * fractionX;
        const py = r.top + r.height * fractionY;
        if (px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight) continue;
        if (hitsTarget(px, py)) {
          point = { x: px, y: py };
          break;
        }
      }
      const centerX = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
      const centerY = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
      if (!point) {
        const blocker = document.elementFromPoint(centerX, centerY);
        const blockerText = blocker ? clean(blocker.innerText).slice(0, 40) : "";
        const blockerClass = blocker && typeof blocker.className === "string" ? blocker.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
        const obscuredBy = blocker
          ? blocker.tagName.toLowerCase() + (blocker.id ? "#" + blocker.id : "") + (blockerClass ? "." + blockerClass : "") + (blockerText ? ' "' + blockerText + '"' : "")
          : "";
        document.dispatchEvent(new CustomEvent("ghostab-mouse", {
          bubbles: true,
          detail: { x: centerX, y: centerY, withClick: false, label: "Bloqueado · " + (blockerText || elementName || el.tagName.toLowerCase()), tone: "warn" }
        }));
        return { error: "element-obscured", obscuredBy, text: elementName, x: Math.round(centerX), y: Math.round(centerY) };
      }
      const x = point.x;
      const y = point.y;
      const label = prefix && elementName ? prefix + " · " + elementName : (prefix || elementName);
      document.dispatchEvent(new CustomEvent("ghostab-mouse", {
        bubbles: true,
        detail: { x, y, withClick, label }
      }));
      const host = document.getElementById("ghostab-cursor");
      const durationMs = host && host.dataset.durationMs !== undefined ? Number(host.dataset.durationMs) : 280;
      const originX = host && host.dataset.originX !== undefined ? Number(host.dataset.originX) : NaN;
      const originY = host && host.dataset.originY !== undefined ? Number(host.dataset.originY) : NaN;
      return {
        ok: true,
        x: Math.round(x),
        y: Math.round(y),
        text: elementName,
        tag: el.tagName.toLowerCase(),
        idx,
        durationMs,
        originX,
        originY
      };
    },
    [
      message.selector || "",
      message.text || "",
      Number.isInteger(message.index) ? message.index : 0,
      Boolean(animateClick),
      actionLabel || "",
      message.ref || "",
      rectSeen,
      acceptMoving
    ]
  );
  let lastRect = null;
  for (let check = 0; check < maxStabilityChecks; check += 1) {
    const outcome = await locateInPage(lastRect, false);
    if (!outcome || !outcome.settling) return outcome;
    lastRect = outcome.rect;
    await sleep(stabilityCheckMs);
  }
  return locateInPage(lastRect, true);
}

async function waitInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const timeoutMs = Number(message.timeoutMs) || 12000;
  const text = message.text ? String(message.text) : "";
  const selector = message.selector ? String(message.selector) : "";
  if (message.ms) {
    await sleep(Math.min(10000, Number(message.ms) || 0));
    return { ok: true, tabId: tab.id };
  }
  const start = Date.now();
  await waitForTabLoad(tab.id, timeoutMs);
  if (!text && !selector) {
    const current = await getExistingTab(tab.id);
    return { ok: true, tabId: tab.id, url: current ? current.url : "" };
  }
  while (Date.now() - start < timeoutMs) {
    const isPresent = await runInTab(
      tab.id,
      (wantedText, wantedSelector) => {
        if (wantedSelector && document.querySelector(wantedSelector)) return true;
        if (wantedText && document.body && document.body.innerText.includes(wantedText)) return true;
        return false;
      },
      [text, selector]
    );
    if (isPresent) {
      const current = await getExistingTab(tab.id);
      return { ok: true, tabId: tab.id, url: current ? current.url : "" };
    }
    await sleep(100);
  }
  return { ok: false, error: "timeout", tabId: tab.id };
}

async function readPage(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const maxText = Number(message.maxText) || 8000;
  const data = await runInTab(
    tab.id,
    (limit) => {
      const isVisible = (el) => {
        if (!el) return false;
        const computedStyle = window.getComputedStyle(el);
        if (computedStyle.display === "none" || computedStyle.visibility === "hidden" || Number(computedStyle.opacity) === 0) {
          return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]'))
        .filter(isVisible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: clean(el.innerText || el.value || el.getAttribute("aria-label")),
            ariaLabel: el.getAttribute("aria-label") || "",
            disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"),
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2)
          };
        })
        .filter((b) => b.text || b.ariaLabel);
      const links = Array.from(document.querySelectorAll("a[href]"))
        .filter(isVisible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: clean(el.innerText || el.getAttribute("aria-label")),
            href: el.getAttribute("href") || "",
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2)
          };
        })
        .filter((l) => l.text);
      const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4"))
        .filter(isVisible)
        .map((el) => ({ tag: el.tagName.toLowerCase(), text: clean(el.innerText) }))
        .filter((t) => t.text);
      const fields = Array.from(document.querySelectorAll("input, textarea, select"))
        .filter(isVisible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            tag: el.tagName.toLowerCase(),
            type: el.type || "",
            name: el.name || el.id || "",
            placeholder: el.placeholder || "",
            value: el.type === "password" ? "(hidden)" : String(el.value || "").slice(0, 200),
            disabled: Boolean(el.disabled),
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2)
          };
        });
      return {
        url: location.href,
        title: document.title,
        viewport: {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
          hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth
        },
        headings,
        buttons,
        links: links.slice(0, 60),
        fields: fields.slice(0, 40),
        text: String((document.body && document.body.innerText) || "").slice(0, limit)
      };
    },
    [maxText]
  );
  return { tabId: tab.id, windowId: tab.windowId, ...(data || {}) };
}

async function clickElement(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  const target = await locateAndAnimate(tab.id, message, true, "Clicando");
  if (!target || target.error) return target || { error: "click-failed" };
  await waitForCursor(message, target.durationMs);
  const clickResult = await tryCdp(message, () => cdpClick(tab.id, target.x, target.y, clickOptions(message)));
  if (clickResult) return { tabId: tab.id, cdp: true, ...target };
  await runInTab(
    tab.id,
    (selector, text, index, x, y, doubleClick) => {
      const isVisible = (el) => {
        const computedStyle = window.getComputedStyle(el);
        if (computedStyle.display === "none" || computedStyle.visibility === "hidden") return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
      let el = null;
      if (selector) {
        const matchList = Array.from(document.querySelectorAll(selector)).filter(isVisible);
        el = matchList[index] || matchList[0] || null;
      } else if (text) {
        const wanted = clean(text).toLowerCase();
        const candidates = Array.from(
          document.querySelectorAll('button, a, [role="button"], [role="option"], [role="menuitem"], [role="tab"], input[type="submit"], label, span, div')
        ).filter(isVisible);
        const exactMatches = candidates.filter((item) => clean(item.innerText || item.value || item.getAttribute("aria-label")).toLowerCase() === wanted);
        const partialMatches = candidates.filter((item) => clean(item.innerText || item.value || item.getAttribute("aria-label")).toLowerCase().includes(wanted));
        const matchList = exactMatches.length ? exactMatches : partialMatches;
        el = matchList[index] || matchList[0] || null;
      }
      if (!el) el = document.elementFromPoint(x, y);
      if (!el) return;
      const clickable = el.closest('a, button, [role="button"], [role="option"], [role="menuitem"], [role="tab"], input[type="submit"], label') || el;
      clickable.focus && clickable.focus();
      if (typeof PointerEvent === "function") {
        clickable.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType: "mouse", isPrimary: true }));
      }
      clickable.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      if (typeof PointerEvent === "function") {
        clickable.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType: "mouse", isPrimary: true }));
      }
      clickable.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      clickable.click();
      if (doubleClick) {
        clickable.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      }
    },
    [
      message.selector || "",
      message.text || "",
      Number.isInteger(message.index) ? message.index : 0,
      target.x,
      target.y,
      Boolean(message.doubleClick)
    ]
  );
  return { tabId: tab.id, cdp: false, ...target };
}

async function hoverElement(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  const target = await locateAndAnimate(tab.id, message, false, "Hover");
  if (!target || target.error) return target || { error: "hover-failed" };
  await waitForCursor(message, target.durationMs);
  const hoverResult = await tryCdp(message, () => cdpHover(tab.id, target.x, target.y));
  if (hoverResult) return { tabId: tab.id, cdp: true, ...target };
  await runInTab(
    tab.id,
    (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el) return;
      el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false, cancelable: false, clientX: x, clientY: y }));
      el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    },
    [target.x, target.y]
  );
  return { tabId: tab.id, cdp: false, ...target };
}

async function dragElement(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  const originSpec = message.origin && typeof message.origin === "object"
    ? message.origin
    : { x: message.x1, y: message.y1, selector: message.sourceSelector, text: message.sourceText };
  const destinationSpec = message.destination && typeof message.destination === "object"
    ? message.destination
    : { x: message.x2, y: message.y2, selector: message.targetSelector, text: message.targetText };
  const origin = await locateAndAnimate(tab.id, originSpec, false, "Arrastando");
  if (!origin || origin.error) return origin || { error: "origin-not-found" };
  await waitForCursor(message, origin.durationMs);
  const destination = await locateAndAnimate(tab.id, destinationSpec, true, "Soltando");
  if (!destination || destination.error) return destination || { error: "destination-not-found" };
  await waitForCursor(message, destination.durationMs);
  const dragResult = await tryCdp(message, () => cdpDrag(tab.id, origin.x, origin.y, destination.x, destination.y));
  if (dragResult) return { tabId: tab.id, cdp: true, origin, destination };
  await runInTab(
    tab.id,
    (x1, y1, x2, y2) => {
      const sourceEl = document.elementFromPoint(x1, y1);
      const targetEl = document.elementFromPoint(x2, y2) || sourceEl;
      if (!sourceEl) return;
      sourceEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: x1, clientY: y1 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: x2, clientY: y2 }));
      targetEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: x2, clientY: y2 }));
    },
    [origin.x, origin.y, destination.x, destination.y]
  );
  return { tabId: tab.id, cdp: false, origin, destination };
}

async function ensureLogin(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const checkLoginScreen = () => runInTab(tab.id, () => {
    const url = location.href;
    const hasPassword = Boolean(document.querySelector('input[type="password"]'));
    const buttons = Array.from(document.querySelectorAll('button, input[type="submit"]'));
    const loginButton = buttons.find((el) => String(el.innerText || el.value || "").trim().toLowerCase() === "Entrar".toLowerCase());
    return {
      url,
      onLoginScreen: /\/login\b/i.test(url) || (hasPassword && Boolean(loginButton)),
      hasLoginButton: Boolean(loginButton)
    };
  });
  let state = await checkLoginScreen();
  if (!state || !state.onLoginScreen) {
    return { ok: true, tabId: tab.id, alreadyLoggedIn: true, attempts: 0, url: state ? state.url : tab.url };
  }
  const maxAttempts = Math.max(1, Math.min(3, Number(message.attempts) || 2));
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await sleep(650);
    if (hasCdp()) {
      const formPoint = await runInTab(tab.id, () => {
        const ref = document.querySelector('h1, h2, form');
        if (!ref) return null;
        const r = ref.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
      }).catch(() => null);
      if (formPoint && Number.isFinite(formPoint.x) && Number.isFinite(formPoint.y)) {
        await cdpClick(tab.id, formPoint.x, formPoint.y, false).catch(() => {});
        await sleep(350);
      }
    }
    await clickElement({ tabId: tab.id, text: "Entrar", forceCdp: true });
    if (hasCdp()) {
      await cdpWaitForNetworkIdle(tab.id, 700, 10000).catch(() => {});
    } else {
      await sleep(1800);
    }
    await sleep(500);
    state = await checkLoginScreen();
    if (state && !state.onLoginScreen) {
      return { ok: true, tabId: tab.id, alreadyLoggedIn: false, attempts: attempt, url: state.url };
    }
  }
  return { ok: false, error: "login-not-completed", tabId: tab.id, attempts: maxAttempts, url: state ? state.url : tab.url };
}

async function typeText(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  const text = String(message.text ?? message.value ?? "");
  let focusedField = null;
  if (message.selector || message.placeholder || message.ref) {
    focusedField = await focusField(tab.id, message.selector || "", message.placeholder || "", message.ref || "");
    if (!focusedField || focusedField.error) return focusedField || { error: "field-not-found" };
    await waitForCursor(message, focusedField.durationMs);
  } else {
    await showCursorLabel(tab.id, "Digitando", text);
  }
  const typingResult = await tryCdp(message, async () => {
    if (focusedField) await cdpClick(tab.id, focusedField.x, focusedField.y, false);
    return cdpType(tab.id, text, Boolean(message.humanLike));
  });
  if (typingResult) return { tabId: tab.id, ...typingResult };
  const typed = await runInTab(
    tab.id,
    (sel, placeholderText, value, targetRef) => {
      let el = targetRef && window.__ghostabPage ? window.__ghostabPage.byRef(targetRef) : null;
      if (!el && sel) el = document.querySelector(sel);
      if (!el && placeholderText) {
        const p = placeholderText.toLowerCase();
        el = Array.from(document.querySelectorAll("input, textarea")).find(
          (item) => (item.placeholder || "").toLowerCase().includes(p)
        );
      }
      if (!el) el = document.activeElement;
      if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA" && !el.isContentEditable)) return false;
      el.focus();
      if (el.isContentEditable) {
        el.textContent = String(el.textContent || "") + value;
      } else {
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
        setter.call(el, String(el.value || "") + value);
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
    [message.selector || "", message.placeholder || "", text, message.ref || ""]
  );
  if (!typed) return { error: "field-not-found", tabId: tab.id };
  return { tabId: tab.id, ok: true, cdp: false, size: text.length };
}

async function focusField(tabId, selector, placeholder, ref) {
  return runInTab(
    tabId,
    async (sel, placeholderText, targetRef) => {
      let el = targetRef && window.__ghostabPage ? window.__ghostabPage.byRef(targetRef) : null;
      if (targetRef && !el) return { error: "ref-not-found" };
      if (!el && sel) el = document.querySelector(sel);
      if (!el && placeholderText) {
        const p = placeholderText.toLowerCase();
        el = Array.from(document.querySelectorAll("input, textarea")).find(
          (item) => (item.placeholder || "").toLowerCase().includes(p)
        );
      }
      if (!el) return { error: "field-not-found" };
      const rectBefore = el.getBoundingClientRect();
      const offscreen = rectBefore.top < 24 || rectBefore.bottom > window.innerHeight - 24 || rectBefore.left < 0 || rectBefore.right > window.innerWidth;
      if (offscreen) {
        el.scrollIntoView({ block: "center", behavior: "instant" });
      }
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const fieldLabel = el.placeholder || el.name || el.id || "";
      const label = fieldLabel ? "Digitando · " + fieldLabel : "Digitando";
      document.dispatchEvent(new CustomEvent("ghostab-mouse", {
        bubbles: true,
        detail: { x, y, withClick: true, label }
      }));
      const host = document.getElementById("ghostab-cursor");
      const durationMs = host && host.dataset.durationMs !== undefined ? Number(host.dataset.durationMs) : 280;
      return { ok: true, x: Math.round(x), y: Math.round(y), tag: el.tagName.toLowerCase(), name: el.name || el.id || "", durationMs };
    },
    [selector, placeholder, ref || ""]
  );
}

async function fillField(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  const target = await focusField(tab.id, message.selector || "", message.placeholder || "", message.ref || "");
  if (!target || target.error) return target || { error: "field-not-found" };
  await waitForCursor(message, target.durationMs);
  const fillResult = await tryCdp(message, async () => {
    await cdpClick(tab.id, target.x, target.y, false);
    await cdpKey(tab.id, "a", 2);
    await cdpKey(tab.id, "Backspace", 0);
    return cdpType(tab.id, String(message.value ?? ""), Boolean(message.humanLike));
  });
  if (fillResult) return { tabId: tab.id, cdp: true, ...target };
  const filled = await runInTab(
    tab.id,
    (sel, placeholderText, value, targetRef) => {
      let el = targetRef && window.__ghostabPage ? window.__ghostabPage.byRef(targetRef) : null;
      if (!el && sel) el = document.querySelector(sel);
      if (!el && placeholderText) {
        const p = placeholderText.toLowerCase();
        el = Array.from(document.querySelectorAll("input, textarea")).find(
          (item) => (item.placeholder || "").toLowerCase().includes(p)
        );
      }
      if (!el) return false;
      el.focus();
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, String(value ?? ""));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
    [message.selector || "", message.placeholder || "", message.value ?? "", message.ref || ""]
  );
  if (!filled) return { error: "field-not-found", tabId: tab.id };
  return { tabId: tab.id, cdp: false, ...target };
}

async function pressKey(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  const keyName = String(message.key || "Enter");
  const repeatCount = Number(message.repeat) || 1;
  await showCursorLabel(tab.id, "Tecla · " + keyName + (repeatCount > 1 ? " ×" + repeatCount : ""));
  const keyResult = await tryCdp(message, () => cdpKeys(tab.id, keyName, message.repeat, message.modifiers));
  if (keyResult) return { tabId: tab.id, ...keyResult };
  const domResult = await runInTab(
    tab.id,
    (selector, key) => {
      const target = (selector ? document.querySelector(selector) : null) || document.activeElement || document.body;
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
      return { ok: true, cdp: false, key: key };
    },
    [message.selector || "", keyName]
  );
  return { tabId: tab.id, ...(domResult || { ok: true, cdp: false, key: keyName }) };
}

async function uploadFiles(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!hasCdp()) return { error: "cdp-unavailable" };
  const files = Array.isArray(message.files)
    ? message.files.map(String)
    : (message.file ? [String(message.file)] : []);
  if (!files.length) return { error: "file-required" };
  const res = await cdpUpload(tab.id, message.selector || 'input[type="file"]', files, message.ref || "");
  return { tabId: tab.id, ...res };
}

async function scrollPage(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const directionVectors = {
    down: [0, 1],
    up: [0, -1],
    right: [1, 0],
    left: [-1, 0]
  };
  const vector = directionVectors[String(message.direction || "").toLowerCase()] || null;
  const step = 100 * (Number(message.amount) || 3);
  const hasPoint = typeof message.pointX === "number" && typeof message.pointY === "number";
  const data = await runInTab(
    tab.id,
    (selector, ref, offset, point, x, y, deltaY, arrow) => {
      const byRef = ref && window.__ghostabPage ? window.__ghostabPage.byRef(ref) : null;
      if (ref && !byRef) return { error: "ref-not-found" };
      const position = () => ({ ok: true, scrollX: window.scrollX, scrollY: window.scrollY });
      const pointCursor = (px, py, label) => {
        document.dispatchEvent(new CustomEvent("ghostab-mouse", {
          bubbles: true,
          detail: { x: px, y: py, withClick: false, label }
        }));
      };
      if (byRef && !offset) {
        byRef.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const rect = byRef.getBoundingClientRect();
        const name = String(byRef.innerText || byRef.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 30);
        pointCursor(rect.left + rect.width / 2, rect.top + rect.height / 2, name ? "Rolando até · " + name : "Rolando até o elemento");
        return position();
      }
      if (offset) {
        const [dx, dy] = offset;
        const pointX = point ? point[0] : window.innerWidth / 2;
        const pointY = point ? point[1] : window.innerHeight / 2;
        pointCursor(pointX, pointY, "Rolando " + arrow);
        let container = byRef || document.elementFromPoint(pointX, pointY);
        while (container && container !== document.body && container !== document.documentElement) {
          const computedStyle = window.getComputedStyle(container);
          const scrollsY = dy !== 0 && /auto|scroll/.test(computedStyle.overflowY) && container.scrollHeight > container.clientHeight;
          const scrollsX = dx !== 0 && /auto|scroll/.test(computedStyle.overflowX) && container.scrollWidth > container.clientWidth;
          if (scrollsY || scrollsX) break;
          container = container.parentElement;
        }
        const isPage = !container || container === document.body || container === document.documentElement;
        (isPage ? window : container).scrollBy({ left: dx, top: dy, behavior: "instant" });
        return position();
      }
      const target = selector ? document.querySelector(selector) : window;
      if (!target) return { error: "container-not-found" };
      if (typeof deltaY === "number" && deltaY !== 0) {
        target.scrollBy({ top: deltaY, behavior: "instant" });
      } else {
        target.scrollTo({ left: Number(x) || 0, top: Number(y) || 0, behavior: "instant" });
      }
      return position();
    },
    [
      message.selector || "",
      message.ref || "",
      vector ? [vector[0] * step, vector[1] * step] : null,
      hasPoint ? [message.pointX, message.pointY] : null,
      message.x ?? null,
      message.y ?? null,
      message.deltaY ?? null,
      { down: "↓", up: "↑", right: "→", left: "←" }[String(message.direction || "").toLowerCase()] || ""
    ]
  );
  return { tabId: tab.id, ...(data || {}) };
}

function waitForPaint(tabId) {
  return runInTab(
    tabId,
    async (limitMs) => {
      const visibleImages = Array.from(document.images).filter((image) => {
        const r = image.getBoundingClientRect();
        return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
      });
      const decoded = Promise.all(visibleImages.map((image) => image.decode().catch(() => null)));
      await Promise.race([decoded, new Promise((resolve) => setTimeout(resolve, limitMs))]);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return true;
    },
    [paintSettleLimitMs]
  ).catch(() => false);
}

async function screenshotTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  await chrome.tabs.sendMessage(tab.id, { action: "cursor-capture-start" }).catch(() => {});
  let base64 = "";
  let usedCdp = false;
  let dimensions = {};
  try {
    if (message.delayMs) await sleep(Number(message.delayMs) || 0);
    await Promise.race([waitForPaint(tab.id), sleep(paintSettleLimitMs + 500)]);
    if (hasCdp() && message.cdp !== false) {
      const shot = await cdpScreenshot(tab.id, Boolean(message.fullPage), screenshotOptions(message));
      base64 = shot.imageBase64 || "";
      if (!base64) return { error: "screenshot-no-response", tabId: tab.id };
      dimensions = { format: shot.format, width: shot.width, height: shot.height, resize: shot.resize };
      usedCdp = true;
    } else {
      const [previousTab] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      if (!previousTab || previousTab.id !== tab.id) {
        await chrome.tabs.update(tab.id, { active: true });
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      base64 = dataUrl.replace(/^data:image\/png;base64,/, "");
      if (!message.focus && previousTab && previousTab.id !== tab.id) {
        await chrome.tabs.update(previousTab.id, { active: true }).catch(() => {});
      }
    }
  } finally {
    await chrome.tabs.sendMessage(tab.id, { action: "cursor-capture-end" }).catch(() => {});
  }
  const current = await getExistingTab(tab.id);
  const viewportSize = await runInTab(tab.id, () => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight
  })).catch(() => null);
  return {
    ok: true,
    cdp: usedCdp,
    fullPage: Boolean(message.fullPage),
    tabId: tab.id,
    windowId: tab.windowId,
    url: current ? current.url : "",
    title: current ? current.title : "",
    ...(viewportSize || {}),
    ...dimensions,
    imageBase64: base64
  };
}

async function readConsoleInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!hasCdp()) return { error: "cdp-unavailable" };
  const clear = Boolean(message.clear);
  const cdp = cdpReadConsole(tab.id, clear, message);
  if (cdp) return { tabId: tab.id, channel: "console", ...cdp };
  return { tabId: tab.id, channel: "console", available: false, source: "cdp", total: 0, items: [] };
}

async function readNetworkInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!hasCdp()) return { error: "cdp-unavailable" };
  const filter = String(message.filter || "");
  const clear = Boolean(message.clear);
  const cdp = cdpReadNetwork(tab.id, filter, clear);
  if (cdp) return { tabId: tab.id, channel: "network", ...cdp };
  return { tabId: tab.id, channel: "network", available: false, source: "cdp", total: 0, items: [] };
}

async function selectAntdOption(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const option = String(message.option || "");
  if (!option) return { error: "option-required" };
  await focusIfRequested(tab, message.focus);
  const field = await runInTab(
    tab.id,
    async (selector, fieldName) => {
      const isVisible = (el) => {
        const e = window.getComputedStyle(el);
        if (e.display === "none" || e.visibility === "hidden" || e.opacity === "0") return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const clean = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
      let target = selector ? document.querySelector(selector) : null;
      if (!target && fieldName) {
        const term = clean(fieldName);
        const selects = Array.from(document.querySelectorAll(".ant-select")).filter(isVisible);
        target = selects.find((el) => {
          const input = el.querySelector("input");
          const id = input ? (input.id || input.name || "") : "";
          const placeholder = el.querySelector(".ant-select-selection-placeholder");
          const item = el.closest(".ant-form-item");
          const label = item ? item.querySelector("label") : null;
          return clean(id).includes(term)
            || clean(placeholder && placeholder.textContent).includes(term)
            || clean(label && label.textContent).includes(term);
        });
      }
      if (!target) return { error: "select-not-found" };
      const rectBefore = target.getBoundingClientRect();
      const offscreen = rectBefore.top < 24 || rectBefore.bottom > window.innerHeight - 24 || rectBefore.left < 0 || rectBefore.right > window.innerWidth;
      if (offscreen) {
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
      const r = target.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      document.dispatchEvent(new CustomEvent("ghostab-mouse", {
        bubbles: true,
        detail: { x, y, withClick: true, label: "Abrindo seletor" }
      }));
      const host = document.getElementById("ghostab-cursor");
      const durationMs = host && host.dataset.durationMs !== undefined ? Number(host.dataset.durationMs) : 280;
      return { ok: true, x: Math.round(x), y: Math.round(y), durationMs };
    },
    [message.selector || "", message.field || message.placeholder || ""]
  );
  if (!field || field.error) return field || { error: "select-not-found" };
  await waitForCursor(message, field.durationMs);
  const useCdp = hasCdp() && message.cdp !== false;
  if (useCdp) {
    await cdpClick(tab.id, field.x, field.y, false);
  } else {
    await runInTab(
      tab.id,
      (selector, fieldName) => {
        const clean = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
        let target = selector ? document.querySelector(selector) : null;
        if (!target && fieldName) {
          const term = clean(fieldName);
          target = Array.from(document.querySelectorAll(".ant-select")).find((el) => {
            const input = el.querySelector("input");
            const id = input ? (input.id || input.name || "") : "";
            const placeholder = el.querySelector(".ant-select-selection-placeholder");
            const item = el.closest(".ant-form-item");
            const label = item ? item.querySelector("label") : null;
            return clean(id).includes(term)
              || clean(placeholder && placeholder.textContent).includes(term)
              || clean(label && label.textContent).includes(term);
          });
        }
        const trigger = target ? (target.querySelector(".ant-select-selector") || target) : null;
        if (!trigger) return;
        trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        trigger.click();
      },
      [message.selector || "", message.field || message.placeholder || ""]
    );
  }
  await sleep(280);
  if (message.search) {
    if (useCdp) {
      await cdpType(tab.id, option);
    } else {
      await runInTab(
        tab.id,
        (value) => {
          const input = document.activeElement && document.activeElement.tagName === "INPUT"
            ? document.activeElement
            : document.querySelector(".ant-select-open input");
          if (!input) return;
          input.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        },
        [option]
      );
    }
    await sleep(300);
  }
  const optionItem = await runInTab(
    tab.id,
    async (optionText) => {
      const isVisible = (el) => {
        const e = window.getComputedStyle(el);
        if (e.display === "none" || e.visibility === "hidden" || e.opacity === "0") return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const wantedLower = clean(optionText).toLowerCase();
      const options = Array.from(document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option, [role="option"]')).filter(isVisible);
      const exactMatch = options.find((el) => clean(el.textContent).toLowerCase() === wantedLower);
      const partialMatch = options.find((el) => clean(el.textContent).toLowerCase().includes(wantedLower));
      const chosen = exactMatch || partialMatch;
      if (!chosen) return { error: "option-not-found", availableOptions: options.slice(0, 12).map((o) => clean(o.textContent)) };
      const rectBefore = chosen.getBoundingClientRect();
      const offscreen = rectBefore.top < 24 || rectBefore.bottom > window.innerHeight - 24;
      if (offscreen) {
        chosen.scrollIntoView({ block: "center", behavior: "instant" });
      }
      const r = chosen.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const name = clean(chosen.textContent);
      document.dispatchEvent(new CustomEvent("ghostab-mouse", {
        bubbles: true,
        detail: { x, y, withClick: true, label: "Selecionando · " + name }
      }));
      const host = document.getElementById("ghostab-cursor");
      const durationMs = host && host.dataset.durationMs !== undefined ? Number(host.dataset.durationMs) : 280;
      return { ok: true, x: Math.round(x), y: Math.round(y), chosen: name, durationMs };
    },
    [option]
  );
  if (!optionItem || optionItem.error) return optionItem || { error: "option-not-found" };
  await waitForCursor(message, optionItem.durationMs);
  if (useCdp) {
    await cdpClick(tab.id, optionItem.x, optionItem.y, false);
  } else {
    await runInTab(
      tab.id,
      (optionText) => {
        const clean = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
        const wantedLower = clean(optionText);
        const options = Array.from(document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option, [role="option"]'));
        const chosen = options.find((el) => clean(el.textContent) === wantedLower)
          || options.find((el) => clean(el.textContent).includes(wantedLower));
        if (!chosen) return;
        chosen.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        chosen.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
        chosen.click();
      },
      [option]
    );
  }
  if (!message.keepOpen) {
    await sleep(120);
    if (hasCdp()) {
      await cdpKey(tab.id, "Escape", 0).catch(() => {});
    }
    await runInTab(tab.id, () => {
      const openSelectInput = document.querySelector(".ant-select-open input");
      if (openSelectInput) {
        openSelectInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true }));
        openSelectInput.blur();
      }
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    }).catch(() => {});
  }
  return { tabId: tab.id, cdp: useCdp, option: optionItem.chosen };
}

async function readToastsInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const data = await runInTab(tab.id, () => {
    const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const matchList = [];
    for (const el of document.querySelectorAll(".ant-notification-notice")) {
      const title = clean(el.querySelector(".ant-notification-notice-message")?.textContent);
      const description = clean(el.querySelector(".ant-notification-notice-description")?.textContent);
      const classNameText = String(el.className || "");
      const type = classNameText.includes("error") ? "error" : classNameText.includes("warning") ? "warning" : classNameText.includes("success") ? "success" : "info";
      matchList.push({ origin: "notification", type, title, description });
    }
    for (const el of document.querySelectorAll(".ant-message-notice")) {
      const text = clean(el.textContent);
      const classNameText = String(el.innerHTML || "");
      const type = classNameText.includes("error") ? "error" : classNameText.includes("warning") ? "warning" : classNameText.includes("success") ? "success" : "info";
      if (text) matchList.push({ origin: "message", type, title: text, description: "" });
    }
    return { total: matchList.length, items: matchList };
  });
  return { tabId: tab.id, ...(data || { total: 0, items: [] }) };
}

async function readResponseBodyInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!hasCdp()) return { error: "cdp-unavailable" };
  if (!message.requestId) return { error: "requestId-required" };
  const res = await cdpResponseBody(tab.id, message.requestId);
  return { tabId: tab.id, ...res };
}

async function runBatch(message) {
  const steps = Array.isArray(message.steps) ? message.steps : [];
  if (!steps.length) return { error: "steps-required" };
  const results = [];
  let batchTabId = message.tabId;
  let error = "";
  for (const step of steps) {
    const stepAction = String((step && step.action) || "");
    let output;
    if (!stepAction || stepAction === "batch" || stepAction === "reload") {
      output = { error: "invalid-step" };
    } else {
      const command = { groupName: message.groupName, ...step };
      if (command.tabId === undefined && batchTabId !== undefined) command.tabId = batchTabId;
      try {
        output = (await handle(command)) || { error: "no-response" };
      } catch (thrown) {
        output = { error: String(thrown && thrown.message ? thrown.message : thrown) };
      }
    }
    results.push({ action: stepAction, ...output });
    if (batchTabId === undefined && output.tabId) batchTabId = output.tabId;
    if (output.error && message.continueOnError !== true) {
      error = "step " + results.length + " (" + stepAction + "): " + output.error;
      break;
    }
  }
  const summary = { tabId: batchTabId, executed: results.length, total: steps.length, results };
  return error ? { error: error, ...summary } : { ok: true, ...summary };
}

async function runJsInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!hasCdp()) return { error: "cdp-unavailable" };
  const res = await cdpEvaluate(tab.id, String(message.code || message.text || ""));
  return { tabId: tab.id, ...res };
}

async function runWithPageHelpers(tabId, func, args) {
  await chrome.scripting.executeScript({
    target: { tabId: tabId },
    world: "MAIN",
    files: ["page.js"]
  });
  return runInTab(tabId, func, args);
}

async function readTreeInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (typeof cdpAccessibilityTree !== "function") return { error: "cdp-unavailable" };
  const data = await cdpAccessibilityTree(tab.id, {
    filter: String(message.filter || ""),
    depth: Number(message.depth) || 0,
    maxChars: Number(message.maxChars) || 0,
    ref: String(message.ref || "")
  });
  const current = await getExistingTab(tab.id);
  return { tabId: tab.id, url: current ? current.url : "", title: current ? current.title : "", ...data };
}

async function findInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (typeof cdpFindElements !== "function") return { error: "cdp-unavailable" };
  const data = await cdpFindElements(tab.id, String(message.query || message.text || ""), Number(message.limit) || 0);
  return { tabId: tab.id, ...data };
}

async function readTextInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const data = await runWithPageHelpers(
    tab.id,
    (limit) => window.__ghostabPage.mainText(limit),
    [Number(message.maxText) || 0]
  );
  return { tabId: tab.id, ...(data || { error: "read-failed" }) };
}

async function setFieldValue(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!message.ref) return { error: "ref-required" };
  const pointed = await locateAndAnimate(tab.id, { ref: message.ref }, true, "Preenchendo").catch(() => null);
  if (pointed && pointed.error === "ref-not-found") return { tabId: tab.id, ...pointed };
  const data = await runWithPageHelpers(
    tab.id,
    (ref, value) => window.__ghostabPage.setValue(ref, value),
    [String(message.ref), message.value ?? ""]
  );
  return { tabId: tab.id, ...(data || { error: "no-response" }) };
}

async function navigateHistory(message, vector) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  try {
    if (vector === "back") {
      await chrome.tabs.goBack(tab.id);
    } else {
      await chrome.tabs.goForward(tab.id);
    }
  } catch (error) {
    return { error: "no-history", tabId: tab.id };
  }
  await waitForTabLoad(tab.id, Number(message.timeoutMs) || 15000, true);
  const updatedTab = await getExistingTab(tab.id);
  return {
    tabId: tab.id,
    url: updatedTab ? updatedTab.url : "",
    title: updatedTab ? updatedTab.title : ""
  };
}

async function showDefaultGroup() {
  let group = await findGroup(defaultGroupName, null);
  if (!group) {
    const all = await chrome.tabGroups.query({});
    const testGroups = all.filter((g) => isTestGroup(g.title));
    group = testGroups[testGroups.length - 1] || null;
  }
  if (!group) {
    return openInGroup(homeUrl, defaultGroupName, NaN, false, true);
  }
  await chrome.tabGroups.update(group.id, { collapsed: false });
  const tabs = await chrome.tabs.query({ groupId: group.id });
  if (!tabs.length) {
    return openInGroup(homeUrl, group.title || defaultGroupName, NaN, false, true);
  }
  const lastItem = tabs[tabs.length - 1];
  await chrome.tabs.update(lastItem.id, { active: true });
  await chrome.windows.update(group.windowId, { focused: true });
  return { windowId: group.windowId, tabId: lastItem.id, groupId: group.id, title: group.title };
}

async function closeBridgeTabs() {
  const tabs = await chrome.tabs.query({ url: "http://127.0.0.1:3939/*" });
  const toClose = [];
  for (const tab of tabs) {
    const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });
    if (windowTabs.length <= 1) continue;
    toClose.push(tab.id);
  }
  if (toClose.length) await chrome.tabs.remove(toClose);
}
