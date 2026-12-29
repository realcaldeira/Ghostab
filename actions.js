const defaultGroupName = "Ghostab";
const groupColors = ["orange", "blue", "green", "purple", "cyan", "pink", "yellow", "red"];
const homeUrl = "http://localhost:3000";
const createdTabs = new Set();
const stabilityCheckMs = 40;
const firstPositionCheckMs = 17;
const maxStabilityChecks = 8;
const settleLimitMs = 1000;
const focusLimitMs = 320;
const pointerLeaveMs = 300;
const pointerEnterMs = 100;
const maxClickAttempts = 3;
const maxPassMs = 200;
const pendingPageLimitMs = 10000;
const paintSettleLimitMs = 1500;
const maxFixedWaitMs = 20000;
const deadlineMarginMs = 250;
const lateLoadMs = 2000;
const closeLimitMs = 5000;
const aliveLimitMs = 1000;
const pageHelpersVersion = 5;

function isTestGroup(title) {
  const text = String(title || "");
  return text === defaultGroupName || text.startsWith(defaultGroupName + " ") || text.startsWith(defaultGroupName + "-");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Erro que leva campos a mais para a resposta, além do código.
function actionError(code, details) {
  return Object.assign(new Error(code), { details });
}

function replyFor(error) {
  return { error: String(error && error.message ? error.message : error), ...(error && error.details) };
}

function stopIfExpired(context) {
  if (context && context.expired) throw new Error("timed-out-in-extension");
}

// Devolve uma função que executa uma tarefa por vez, na ordem de chegada.
function createQueue() {
  let last = Promise.resolve();
  return (run) => {
    const turn = last.then(run);
    last = turn.catch(() => {});
    return turn;
  };
}

function hasCdp() {
  return typeof ensureCdp === "function" && typeof chrome !== "undefined" && Boolean(chrome.debugger);
}

function usesCdp(message) {
  return hasCdp() && message.cdp !== false;
}

// Limite de uma espera interna. Vence antes do comando, para a resposta dizer o que faltou em vez de só estourar.
function waitLimit(message, defaultMs) {
  const wanted = Number(message.timeoutMs) || defaultMs;
  const deadline = message.context && message.context.deadline;
  return deadline ? Math.max(1, Math.min(wanted, deadline - Date.now() - deadlineMarginMs)) : wanted;
}

const actionsUsingRefs = new Set(["click", "hover", "fill", "type", "scroll", "form-input", "upload"]);

function refsIn(message, action) {
  if (!message) return [];
  if (action === "drag") return [message.origin, message.destination].map((spec) => spec && spec.ref).filter(Boolean);
  return message.ref && actionsUsingRefs.has(action) ? [message.ref] : [];
}

async function bindRefs(message) {
  if (typeof cdpBindRef !== "function") return;
  for (const ref of refsIn(message, message.action)) {
    const bound = await cdpBindRef(message.tabId, ref).catch(() => false);
    if (!bound) throw actionError("ref-not-found", { ref, tabId: message.tabId });
  }
}

const writeActions = new Set(["click", "type", "fill", "key", "select", "form-input", "upload", "drag", "js", "login"]);

// As que leem a página ou agem nela.
const pageActions = new Set([...writeActions, "hover", "scroll", "tree", "find", "text", "read", "toasts", "screenshot"]);

function hostProtected(tabId, host) {
  return actionError("host-protected", { tabId, host, hint: "read-only host; see protectedHosts in settings" });
}

function requireAllowedSite(action, tabId, url) {
  const isRefused = writeActions.has(action) && typeof isProtectedUrl === "function" && isProtectedUrl(url);
  if (isRefused) throw hostProtected(tabId, new URL(url).hostname);
}

// Roda em cada frame da aba: o endereço dele e o número, entre os iframes da página principal, do que o contém.
function describeFrame() {
  if (window === top) return null;
  let outer = window;
  while (outer.parent !== top) outer = outer.parent;
  return { url: location.href, frameIndex: Array.from({ length: top.length }, (_, index) => top[index]).indexOf(outer) };
}

async function urlsInsideFrame(tabId, frameIndex) {
  const frames = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    injectImmediately: true,
    func: describeFrame
  });
  return frames.map(({ result }) => result).filter((frame) => frame && frame.frameIndex === frameIndex).map((frame) => frame.url);
}

// A aba pode ter navegado depois da primeira checagem. Por isso a página diz, junto com o alvo, em que site está
// e em qual iframe a ação vai cair. Devolve o alvo sem esses dois campos.
async function requireAllowedPlace({ action, tabId }, { site, frameIndex, ...place }) {
  if (site) requireAllowedSite(action, tabId, site);
  if (Number.isInteger(frameIndex) && writeActions.has(action)) {
    for (const url of await urlsInsideFrame(tabId, frameIndex)) requireAllowedSite(action, tabId, url);
  }
  return place;
}

async function applyDialogPolicy(message) {
  if (!hasCdp()) return;
  setDialogPolicy(message.tabId, message);
  // A sessão pode ter sido solta por ociosidade; sem reanexar aqui, ninguém responderia ao diálogo.
  if (message.onDialog === "accept" && usesCdp(message)) await ensureCdp(message.tabId).catch(() => {});
}

// Ações que não agem sobre uma aba que já existe; os passos do batch passam um a um por handle.
const tablessActions = new Set(["ping", "groups", "tabs", "show", "detach-all", "settings", "reload", "batch"]);

// open e close só usam a aba indicada: sem tabId, open cria a sua e close recusa.
async function targetTab(message) {
  if (tablessActions.has(message.action)) return null;
  const onlyExplicit = message.action === "open" || message.action === "close";
  return onlyExplicit ? getExistingTab(Number(message.tabId)) : resolveTab(message.tabId, message.groupName);
}

function dialogsSince(result, startedAt) {
  const session = typeof cdpSessions !== "undefined" && result ? cdpSessions.get(result.tabId) : null;
  if (!session) return [];
  return session.dialogs.filter((dialog) => dialog.at >= startedAt);
}

// Um tabId inválido não pode virar "a aba ativa do grupo": seria agir na aba errada.
function requireValidTabId({ action, tabId }) {
  if (tablessActions.has(action) || tabId === undefined || tabId === null) return;
  if (Number.isInteger(Number(tabId)) && Number(tabId) > 0) return;
  throw actionError("invalid-tab-id", { value: tabId, hint: "use o tabId numérico devolvido por open ou tabs" });
}

// Um download demorado também aparece como página a caminho, mas não troca a da aba: o endereço que passa do limite
// fica aqui e não é esperado de novo.
const lateUrlByTab = new Map();

function isLeavingPage(tab) {
  return Boolean(tab && tab.pendingUrl) && tab.pendingUrl !== lateUrlByTab.get(tab.id);
}

// Com outra página a caminho, a que está na tela é a que está de saída. Devolve a aba já na página nova.
async function waitForPendingPage({ context }, tab) {
  const deadline = Date.now() + pendingPageLimitMs;
  let current = tab;
  while (isLeavingPage(current)) {
    stopIfExpired(context);
    if (Date.now() >= deadline) lateUrlByTab.set(tab.id, current.pendingUrl);
    await sleep(stabilityCheckMs);
    current = await getExistingTab(tab.id);
  }
  if (!current || !current.pendingUrl) lateUrlByTab.delete(tab.id);
  return current || tab;
}

// O Chrome segura um script comum até o HTML terminar de chegar, e há página em que ele nunca termina. Espera por isso até
// lateLoadMs e diz se terminou; a partir daí os scripts rodam no que já chegou.
const lateDocumentByTab = new Map();

async function waitForDocument(tab) {
  if (!tab || tab.status !== "loading") return true;
  const openedAt = await runInTab(tab.id, () => performance.timeOrigin).catch(() => 0);
  if (openedAt && lateDocumentByTab.get(tab.id) === openedAt) return false;
  const arriving = chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => true }).then(() => true, () => true);
  const hasArrived = await Promise.race([arriving, sleep(lateLoadMs)]);
  if (!hasArrived) lateDocumentByTab.set(tab.id, openedAt);
  return Boolean(hasArrived);
}

// O Ghostab trabalha nas abas dele; as outras são do usuário, e só um comando que diga anyTab age nelas.
async function requireOwnTab({ anyTab }, tab) {
  if (anyTab === true || await isOwnTab(tab)) return;
  throw actionError("tab-outside-group", { tabId: tab.id, hint: "use uma aba do Ghostab, aberta com open; para agir nesta mesmo assim, --any-tab ou \"anyTab\": true" });
}

async function checkAndRun(message) {
  requireValidTabId(message);
  const target = await targetTab(message);
  if (!target) return handleAction(message);
  // O close tem a sua própria recusa, que nem o anyTab libera.
  if (message.action !== "close") await requireOwnTab(message, target);
  // Fixa a aba: o grupo pode trocar de aba ativa entre as checagens e a ação.
  message.tabId = target.id;
  // O onDialog do comando anterior acaba aqui, mesmo que este seja recusado logo abaixo.
  if (hasCdp()) setDialogPolicy(target.id, {});
  const usesPage = pageActions.has(message.action);
  const tab = usesPage ? await waitForPendingPage(message, target) : target;
  const hasArrived = usesPage ? await waitForDocument(tab) : true;
  requireAllowedSite(message.action, tab.id, tab.url);
  await bindRefs(message);
  await applyDialogPolicy(message);
  const result = await handleAction(message);
  return hasArrived ? result : { ...result, stillLoading: true };
}

async function handle(request, context) {
  const action = String((request && request.action) || "");
  const startedAt = Date.now();
  const result = await checkAndRun({ ...request, action, context }).catch(replyFor);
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
  const { action } = message;
  delete message.focus;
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
  if (action === "front") {
    return bringToFront(message);
  }
  if (action === "open") {
    const url = String(message.url || "");
    if (!/^https?:\/\//.test(url)) {
      return { error: "invalid-url" };
    }
    const name = String(message.groupName || defaultGroupName).slice(0, 40);
    const result = await openInGroup(url, name, {
      tabId: Number(message.tabId),
      attach: usesCdp(message),
      focus: Boolean(message.focus),
      onCreate: (tabId) => claimCreatedTab(message, tabId)
    });
    if (result.error || !message.waitForLoad) return result;
    return { ...result, ...(await waitForArrival(message, result.tabId, url)) };
  }
  if (action === "navigate") {
    return navigateTab(message);
  }
  if (action === "wait") {
    return waitInTab(message);
  }
  if (action === "close") {
    return closeTab(message);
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
    return detachAllCdp(message.context && message.context.isBusyElsewhere);
  }
  if (action === "wait-for-network") {
    const tab = await resolveTab(message.tabId, message.groupName);
    if (!tab) return { error: "no-tab" };
    if (!hasCdp()) return { error: "cdp-unavailable" };
    const res = await cdpWaitForNetworkIdle(tab.id, message.idleMs, waitLimit(message, 12000), message.context);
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
    if (typeof saveSettingFromCommand !== "function") return { error: "settings-unavailable" };
    if (message.key) return saveSettingFromCommand(String(message.key), message.value);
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
  if (tabId !== undefined && tabId !== null) return getExistingTab(Number(tabId));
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

// Só cai para eventos sintéticos quando não dá para anexar o CDP. Se a ação falhar no meio, o erro sobe:
// repetir por outro caminho clicaria ou digitaria duas vezes.
async function tryCdp(message, tabId, run) {
  if (!usesCdp(message)) return null;
  try {
    await ensureCdp(tabId);
  } catch (error) {
    return null;
  }
  stopIfExpired(message.context);
  return run();
}

// Anexa antes de medir: a faixa de depuração muda a altura da página, e só anexado dá para notar uma navegação no meio.
// Devolve a guarda que precede cada gesto: ela lança se o prazo venceu ou se a página já não é a de message.page.
// Pergunta ao navegador se há troca a caminho: o aviso de que a página trocou chega depois dela, e o gesto cairia na nova.
async function startActing(message, tabId) {
  const isAttached = usesCdp(message) && await ensureCdp(tabId).then(() => true, () => false);
  if (isAttached) message.page = pageMark(tabId);
  return async () => {
    const tab = await getExistingTab(tabId);
    stopIfExpired(message.context);
    if (isLeavingPage(tab) || (isAttached && message.page !== pageMark(tabId))) throw actionError("page-navigated", { tabId });
  };
}

// O caminho sem CDP: quem confere se a página ainda é a mesma é a própria função de page.js.
async function actInPage(guard, tabId, name, ...args) {
  await guard();
  const { error, ...result } = (await callPage(tabId, name, ...args)) || { error: "no-response" };
  if (error) throw actionError(error, { ...result, tabId });
  return result;
}

// O que está no ponto com o ponteiro já em cima dele: a página pode ter aberto algo ali ou trocado o alvo por outra coisa.
async function checkTarget(message, { x, y }) {
  const { error, ...found } = (await callPage(message.tabId, "checkPoint", x, y)) || { error: "no-response" };
  if (error) throw actionError(error, { tabId: message.tabId });
  return requireAllowedPlace(message, found);
}

// Localiza o alvo e clica nele. Se ele saiu do ponto quando o ponteiro chegou, como a foto que um cartão cobre de botões,
// procura de novo, já com a página nesse estado. Devolve o alvo com cdp dizendo se o clique foi por ali.
async function locateAndClick(message, spec, label, options, guard) {
  const { tabId } = message;
  let cover = "";
  let target = null;
  for (let attempt = 1; attempt <= maxClickAttempts; attempt += 1) {
    target = await locateReachable(message, spec, true, label);
    if (!target || target.error) return target || { error: "click-failed" };
    await waitForCursor(message, target.durationMs);
    const isOnTarget = async () => {
      const { isOnTarget: isThere, obscuredBy } = await checkTarget(message, target);
      cover = obscuredBy;
      return isThere;
    };
    const clicked = await tryCdp(message, tabId, () => cdpClick(tabId, target.x, target.y, options, guard, isOnTarget));
    if (!clicked) await actInPage(guard, tabId, "syntheticClick", target.x, target.y, options);
    if (!clicked || clicked.ok) return { cdp: Boolean(clicked), ...target };
  }
  return { error: "element-obscured", obscuredBy: cover, text: target.text, x: target.x, y: target.y };
}

async function waitForCursor(message, durationMs) {
  if (message.waitForCursor !== true) return;
  await sleep(Math.max(80, (durationMs || 280) + 30));
}

function clickOptions(message) {
  return {
    button: message.button === "right" ? "right" : "left",
    clickCount: message.tripleClick ? 3 : (message.doubleClick ? 2 : Number(message.clickCount) || 1),
    modifiers: message.modifierKeys
  };
}

function isValidRegion(region) {
  if (!Array.isArray(region) || region.length !== 4) return false;
  if (region.some((value) => value === null || !Number.isFinite(Number(value)))) return false;
  const [x0, y0, x1, y1] = region.map(Number);
  return x0 >= 0 && y0 >= 0 && x1 > x0 && y1 > y0;
}

function screenshotOptions(message) {
  const wantsJpeg = message.format === "jpeg" || /\.jpe?g$/i.test(String(message.file || ""));
  const hasRegion = Array.isArray(message.region) && message.region.length === 4;
  return {
    format: wantsJpeg ? "jpeg" : "png",
    quality: Number(message.quality) || 0.8,
    scale: Number(message.scale) || 1,
    region: hasRegion ? message.region.map(Number) : null,
    optimizeForSpeed: Boolean(message.fullPage) && !message.context?.inBatch,
    nativeResolution: Boolean(message.nativeResolution)
  };
}

async function focusIfRequested(tab, focus) {
  if (!tab || !focus) return;
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

async function bringToFront(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (tab.groupId > 0) await chrome.tabGroups.update(tab.groupId, { collapsed: false });
  await chrome.tabs.update(tab.id, { active: true });
  const { state } = await chrome.windows.get(tab.windowId);
  if (state === "minimized") await chrome.windows.update(tab.windowId, { state: "normal" });
  await chrome.windows.update(tab.windowId, { focused: true });
  return { ok: true, tabId: tab.id, windowId: tab.windowId };
}

const inGroupingOrder = createQueue();

// A aba criada passa a ser deste comando: usa o onDialog dele e segura os comandos de outros até ele terminar.
function claimCreatedTab(message, tabId) {
  if (hasCdp()) setDialogPolicy(tabId, message);
  if (message.context && message.context.holdTab) message.context.holdTab(tabId);
}

async function createTab(url, windowId, focus) {
  if (!windowId) {
    const newWindow = await chrome.windows.create({ url: url, focused: focus, type: "normal" });
    return (newWindow && newWindow.tabs && newWindow.tabs[0]) || null;
  }
  const tab = await chrome.tabs.create({ url: url, windowId: windowId, active: focus });
  if (focus) await chrome.windows.update(windowId, { focused: true });
  return tab;
}

async function openInGroup(url, name, { tabId, attach = false, focus = false, onCreate } = {}) {
  const attachTo = (id) => (attach && hasCdp() ? ensureCdp(id).catch(() => {}) : null);
  const reused = await getExistingTab(tabId);
  if (reused) {
    await attachTo(reused.id);
    const tab = await chrome.tabs.update(reused.id, focus ? { url: url, active: true } : { url: url });
    if (focus) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    const groupId = await inGroupingOrder(async () => addToGroup(tab, name, await findGroup(name, tab.windowId)));
    return { windowId: tab.windowId, tabId: tab.id, groupId, title: name, url, reused: true };
  }
  // Procurar e criar o grupo precisa ser uma coisa só: duas aberturas ao mesmo tempo criariam dois grupos iguais.
  const opened = await inGroupingOrder(async () => {
    const existingGroup = await findGroup(name, null);
    const windowId = existingGroup ? existingGroup.windowId : await findOpenWindow();
    const tab = await createTab(url, windowId, focus);
    if (!tab) return null;
    createdTabs.add(tab.id);
    if (onCreate) onCreate(tab.id);
    const attaching = attachTo(tab.id);
    return { tab, attaching, groupId: await addToGroup(tab, name, existingGroup) };
  });
  if (!opened) return { error: "no-window" };
  await opened.attaching;
  const { tab, groupId } = opened;
  return { windowId: tab.windowId, tabId: tab.id, groupId, title: name, url, reused: false };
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
  if (usesCdp(message)) {
    await ensureCdp(tab.id).catch(() => {});
  }
  const updateProps = message.focus ? { url: url, active: true } : { url: url };
  await chrome.tabs.update(tab.id, updateProps);
  if (message.focus) {
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  const arrival = message.waitForLoad !== false ? await waitForArrival(message, tab.id, url) : {};
  const updatedTab = await getExistingTab(tab.id);
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    url: updatedTab ? updatedTab.url : url,
    title: updatedTab ? updatedTab.title : "",
    ...arrival
  };
}

async function waitForArrival(message, tabId, url) {
  const loaded = await waitForTabLoad(tabId, waitLimit(message, 15000), true);
  const autoLoginResult = message.autoLogin !== false ? await recoverLoginIfNeeded(message, tabId, url) : null;
  return {
    ...(loaded ? {} : { stillLoading: true }),
    ...(autoLoginResult ? { autoLoginResult } : {})
  };
}

async function recoverLoginIfNeeded(message, tabId, targetUrl) {
  if (/\/login\b/i.test(String(targetUrl || ""))) return null;
  if (typeof isAutoLoginUrl !== "function" || !isAutoLoginUrl(targetUrl)) return null;
  if (typeof isProtectedUrl === "function" && isProtectedUrl(targetUrl)) return null;
  const { context } = message;
  const settled = hasCdp() && await cdpWaitForNetworkIdle(tabId, 400, 6000, context).catch(() => null);
  if (!settled) await sleep(600);
  const landed = await getExistingTab(tabId);
  if (!landed || (typeof isProtectedUrl === "function" && isProtectedUrl(landed.url))) return null;
  const loginResult = await ensureLogin({ action: "login", tabId, attempts: 2, context }).catch(replyFor);
  if (!loginResult || loginResult.alreadyLoggedIn) return null;
  if (!loginResult.ok) return { ok: false, error: loginResult.error || "login-not-completed", attempts: loginResult.attempts };
  const current = await getExistingTab(tabId);
  if (current && current.url !== targetUrl && /^https?:\/\//.test(targetUrl)) {
    await chrome.tabs.update(tabId, { url: targetUrl });
    await waitForTabLoad(tabId, waitLimit(message, 15000), true);
  }
  return { ok: true, reloggedIn: true, attempts: loginResult.attempts };
}

// Aberta pelo Ghostab ou dentro de um grupo dele.
async function isOwnTab(tab) {
  if (createdTabs.has(tab.id)) return true;
  if (!Number.isInteger(tab.groupId) || tab.groupId < 0) return false;
  try {
    const group = await chrome.tabGroups.get(tab.groupId);
    return isTestGroup(group.title);
  } catch (error) {
    return false;
  }
}

const inClosingOrder = createQueue();

// Com o depurador na aba, a pergunta de saída de um formulário não salvo é aceita; sem ele, a aba ficaria presa nela. Numa
// página travada é o contrário: com ele, o Chrome esperaria para sempre que ela respondesse.
async function prepareToClose(tabId) {
  const answering = ensureCdp(tabId).then(() => sendCdp(tabId, "Runtime.evaluate", { expression: "1" }));
  const isAlive = await Promise.race([answering.then(() => true, () => false), sleep(aliveLimitMs)]);
  if (!isAlive) await detachCdp(tabId).catch(() => {});
}

// Contar as abas da janela e fechar é uma coisa só: dois fechamentos ao mesmo tempo fechariam a janela inteira. Devolve o
// motivo de não ter fechado, se houver.
function removeTab({ id, windowId }, withCdp) {
  return inClosingOrder(async () => {
    const windowTabs = await chrome.tabs.query({ windowId });
    if (windowTabs.length <= 1) return "last-tab-in-window";
    if (withCdp) await prepareToClose(id);
    const isClosed = await Promise.race([chrome.tabs.remove(id).then(() => true), sleep(closeLimitMs)]);
    return isClosed ? "" : "tab-not-closed";
  });
}

async function closeTab(message) {
  const tabId = Number(message.tabId);
  if (!Number.isInteger(tabId) || tabId <= 0) return { error: "invalid-tab" };
  const tab = await getExistingTab(tabId);
  if (!tab) {
    createdTabs.delete(tabId);
    return { closed: false, reason: "already-closed" };
  }
  if (!(await isOwnTab(tab))) return { error: "tab-not-created-by-bridge" };
  const refusal = await removeTab(tab, usesCdp(message));
  if (refusal) return { error: refusal, tabId };
  createdTabs.delete(tabId);
  return { closed: true, tabId };
}

// Roda na hora, mesmo com o HTML ainda chegando (ver waitForDocument).
async function injectInTab(tabId, script) {
  try {
    return await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", injectImmediately: true, ...script });
  } catch (error) {
    throw /was removed/.test(error.message) ? actionError("page-navigated", { tabId }) : error;
  }
}

async function runInTab(tabId, func, args = [], world = "MAIN") {
  const results = await injectInTab(tabId, { world, func, args });
  return results && results[0] ? results[0].result : null;
}

// Chama uma função de page.js; só injeta o arquivo quando a página ainda não o tem, como depois de navegar.
async function callPage(tabId, name, ...args) {
  const call = () => runInTab(
    tabId,
    (version, method, values) => {
      const page = window.__ghostabPage;
      if (!page || page.version !== version) return null;
      try {
        return { value: page[method](...values) };
      } catch (error) {
        return { value: { error: "page-error", message: String(error) } };
      }
    },
    [pageHelpersVersion, name, JSON.parse(JSON.stringify(args))]
  );
  let answer = await call();
  if (!answer) {
    await injectInTab(tabId, { files: ["page.js"] });
    answer = await call();
  }
  return answer ? answer.value : null;
}

// Repete uma passada de page.js enquanto ela responder settling. Cada uma recebe o state da anterior e, em mayWait,
// se ainda há tempo: limitMs, contado de novo a cada avanço (o alvo apareceu ou a lista rolou).
async function callUntilSettled(message, name, request, limitMs, onPass = () => {}) {
  let waitedMs = 0;
  let state = {};
  while (true) {
    stopIfExpired(message.context);
    const beganAt = Date.now();
    const mayWait = waitedMs < limitMs;
    onPass();
    // A aba que troca de página no meio da passada derruba o script; a seguinte já roda na página nova.
    const outcome = await callPage(message.tabId, name, { ...request, ...state, mayWait }).catch((error) => {
      if (!mayWait) throw error;
      return { settling: true };
    });
    if (!outcome || !outcome.settling) return outcome;
    state = { ...state, ...outcome.state };
    await sleep(outcome.checkPositionSoon ? firstPositionCheckMs : stabilityCheckMs);
    await waitForDocument(await getExistingTab(message.tabId));
    // A passada que ficou presa até a página seguinte carregar não gasta sozinha o tempo de esperar pelo alvo.
    waitedMs = outcome.hasAdvanced ? 0 : waitedMs + Math.min(Date.now() - beganAt, maxPassMs);
  }
}

// Espera o alvo aparecer e assentar. O comando anterior pode ter levado a outra página, e o alvo ser dela: a guarda
// passa a valer para a página da última passada. A marca é lida antes: se a aba navegar durante a passada, a guarda nota.
async function findTarget(message, name, spec) {
  const markPage = () => {
    if (hasCdp()) message.page = pageMark(message.tabId);
  };
  return callUntilSettled(message, name, spec, settleLimitMs, markPage);
}

// Acha o alvo, espera ele parar de se mover e devolve um ponto em que o clique acerta nele de fato.
async function locateAndAnimate(message, spec, withClick, label, key = "target") {
  if (typeof spec.x === "number" && typeof spec.y === "number") {
    const mustBeVisible = withClick && key === "target";
    const place = await callPage(message.tabId, "pointAt", spec.x, spec.y, { withClick, label, mustBeVisible }).catch(() => null);
    const cursor = await requireAllowedPlace(message, place || { durationMs: 280 });
    return { ...(cursor.error ? {} : { ok: true }), x: Math.round(spec.x), y: Math.round(spec.y), text: "", tag: "", ...cursor };
  }
  const { ref, selector, text, index, selectField, option } = spec;
  const located = await findTarget(message, "locate", { ref, selector, text, index, selectField, option, withClick, label, key });
  return located && requireAllowedPlace(message, located);
}

// Se o alvo está coberto, procura mais uma vez depois de tirar o ponteiro da página e levar até ele: o que cobre pode ser a
// dica do elemento em que o ponteiro estava, e há botão que só funciona com o ponteiro na caixa dele.
async function locateReachable(message, spec, withClick, label, key) {
  const located = await locateAndAnimate(message, spec, withClick, label, key);
  const isBlocked = located && ["element-obscured", "element-disabled"].includes(located.error) && Number.isInteger(located.x);
  if (!isBlocked) return located;
  const hasMoved = await tryCdp(message, message.tabId, async () => {
    await cdpHover(message.tabId, -1, -1);
    await sleep(pointerLeaveMs);
    await cdpHover(message.tabId, located.x, located.y);
    await sleep(pointerEnterMs);
    return true;
  });
  return hasMoved ? locateAndAnimate(message, spec, withClick, label, key) : located;
}

async function waitInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const text = message.text ? String(message.text) : "";
  const selector = message.selector ? String(message.selector) : "";
  if (message.ms) {
    const waitedMs = Math.max(0, Math.min(maxFixedWaitMs, Number(message.ms) || 0));
    await sleep(waitedMs);
    return { ok: true, tabId: tab.id, waitedMs };
  }
  const limitMs = waitLimit(message, 12000);
  if (!text && !selector) {
    const loaded = await waitForTabLoad(tab.id, limitMs);
    const current = await getExistingTab(tab.id);
    if (!current) return { error: "no-tab", tabId: tab.id };
    return { ok: true, tabId: tab.id, url: current.url, ...(loaded ? {} : { stillLoading: true }) };
  }
  const deadline = Date.now() + limitMs;
  let lastProblem = "";
  let foundAt = 0;
  while (Date.now() < deadline) {
    lastProblem = "";
    // Uma navegação no meio da espera derruba o script injetado; é só tentar de novo na página nova.
    const present = await callPage(tab.id, "isPresent", { text, selector }).catch(replyFor);
    if (present && present.error) lastProblem = present.message || present.error;
    const current = await getExistingTab(tab.id);
    if (!current) return { error: "no-tab", tabId: tab.id };
    // Com navegação pendente, o que está na tela ainda é a página que está saindo.
    foundAt = present === true && !current.pendingUrl ? foundAt || Date.now() : 0;
    const loaded = current.status === "complete";
    // Uma imagem que nunca chega não pode segurar a espera por um texto que já apareceu.
    if (foundAt && (loaded || Date.now() - foundAt >= lateLoadMs)) {
      return { ok: true, tabId: tab.id, url: current.url, ...(loaded ? {} : { stillLoading: true }) };
    }
    await sleep(100);
  }
  return { ok: false, error: "timeout", tabId: tab.id, ...(lastProblem ? { detail: lastProblem } : {}) };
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
  const guard = await startActing(message, tab.id);
  const clicked = await locateAndClick(message, message, "Clicando", clickOptions(message), guard);
  return clicked.error ? clicked : { tabId: tab.id, ...clicked };
}

async function hoverElement(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  await startActing(message, tab.id);
  const target = await locateReachable(message, message, false, "Hover");
  if (!target || target.error) return target || { error: "hover-failed" };
  await waitForCursor(message, target.durationMs);
  const hoverResult = await tryCdp(message, tab.id, () => cdpHover(tab.id, target.x, target.y));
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

// Localizar uma ponta pode ter rolado a página e tirado a outra do lugar: mede as duas juntas até repetirem.
async function settleDragPoints(tabId) {
  let previous = null;
  for (let check = 0; check <= maxStabilityChecks; check += 1) {
    const points = await callPage(tabId, "placeDrag", "drag_origin", "drag_destination");
    if (!points || points.error || JSON.stringify(points) === JSON.stringify(previous)) return points;
    previous = points;
    await sleep(stabilityCheckMs);
  }
  return previous;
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
  const guard = await startActing(message, tab.id);
  const givenPoints = [["drag_origin", originSpec], ["drag_destination", destinationSpec]]
    .filter(([, spec]) => typeof spec.x === "number" && typeof spec.y === "number")
    .map(([key, spec]) => [key, spec.x, spec.y]);
  await callPage(tab.id, "anchorDrag", givenPoints);
  const origin = await locateReachable(message, originSpec, false, "Arrastando", "drag_origin");
  if (!origin || origin.error) return { error: "origin-not-found", ...origin, end: "origin" };
  await waitForCursor(message, origin.durationMs);
  const destination = await locateReachable(message, destinationSpec, true, "Soltando", "drag_destination");
  if (!destination || destination.error) return { error: "destination-not-found", ...destination, end: "destination" };
  await waitForCursor(message, destination.durationMs);
  const points = await settleDragPoints(tab.id);
  if (!points || points.error) return { error: "drag-failed", ...points, tabId: tab.id };
  // A página pode ter rolado depois que cada ponta foi conferida: vale o site em que elas estão agora.
  const from = await requireAllowedPlace(message, points.origin);
  const to = await requireAllowedPlace(message, points.destination);
  if (to.x !== destination.x || to.y !== destination.y) {
    await callPage(tab.id, "moveCursor", to.x, to.y, { withClick: true, label: "Soltando" });
  }
  Object.assign(origin, from);
  Object.assign(destination, to);
  const dragResult = await tryCdp(message, tab.id, () => cdpDrag(tab.id, from.x, from.y, to.x, to.y, guard));
  if (!dragResult) await actInPage(guard, tab.id, "syntheticDrag", from, to);
  return { tabId: tab.id, cdp: Boolean(dragResult), origin, destination };
}

async function ensureLogin(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const checkLoginScreen = async () => {
    await waitForDocument(await getExistingTab(tab.id));
    return runInTab(tab.id, () => {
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
  };
  let state = await checkLoginScreen();
  if (!state || !state.onLoginScreen) {
    return { ok: true, tabId: tab.id, alreadyLoggedIn: true, attempts: 0, url: state ? state.url : tab.url };
  }
  const maxAttempts = Math.max(1, Math.min(3, Number(message.attempts) || 2));
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await sleep(650);
    const guard = await startActing(message, tab.id);
    if (hasCdp()) {
      const formPoint = await runInTab(tab.id, () => {
        const ref = document.querySelector('h1, h2, form');
        if (!ref) return null;
        const r = ref.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)), site: location.href };
      }).catch(() => null);
      if (formPoint) {
        const { x, y } = await requireAllowedPlace(message, formPoint);
        await cdpClick(tab.id, x, y, {}, guard).catch(() => {});
        await sleep(350);
      }
    }
    // A tela de login pode redirecionar sozinha enquanto o botão é procurado; logo abaixo se vê onde ela foi parar.
    await clickElement({ action: "login", tabId: tab.id, text: "Entrar", context: message.context }).catch((error) => {
      if (error.message !== "page-navigated") throw error;
    });
    if (hasCdp()) {
      await cdpWaitForNetworkIdle(tab.id, 700, 10000, message.context).catch(() => {});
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
  const hasField = Boolean(message.selector || message.placeholder || message.ref);
  const guard = await startActing(message, tab.id);
  const field = hasField ? await locateField(message) : await reachField(message, callUntilSettled(message, "useFocusedField", { text }, focusLimitMs));
  if (hasField) await waitForCursor(message, field.durationMs);
  const typed = await tryCdp(message, tab.id, async () => {
    const { maxLength } = hasField ? await focusField(message, field, guard) : field;
    return typeInto(message, text, maxLength, guard);
  });
  if (!typed) await actInPage(guard, tab.id, "appendText", text);
  return { tabId: tab.id, ...(typed || { ok: true, cdp: false, size: text.length }), ...(field.obscuredBy ? { obscuredBy: field.obscuredBy } : {}) };
}

// O campo a que uma função de page.js chegou, ou lança o motivo de não dar.
async function reachField(message, reaching) {
  const { error, isClosed, ...details } = await requireAllowedPlace(message, (await reaching) || { error: "field-not-found" });
  if (error) throw actionError(error, { ...details, tabId: message.tabId });
  if (isClosed && !(await acceptsTextInside(message.tabId))) throw actionError("field-not-editable", { tabId: message.tabId });
  return details;
}

// Só a extensão vê o que tem o foco dentro de um componente fechado.
function acceptsTextInside(tabId) {
  return runInTab(tabId, () => {
    let active = document.activeElement;
    let root = chrome.dom.openOrClosedShadowRoot(active);
    while (root && root.activeElement) {
      active = root.activeElement;
      root = chrome.dom.openOrClosedShadowRoot(active);
    }
    return active.matches(":read-write:not(:disabled), iframe, frame, object") || Boolean(active.editContext);
  }, [], "ISOLATED");
}

// Com sites protegidos na lista, confere antes de cada tecla onde está o foco: um Tab pode ter entrado num iframe de um deles.
// A página só fica sabendo disso um instante depois da tecla; quando todos os iframes respondem, ela já soube.
function guardFocus(message, guard) {
  return async () => {
    await guard();
    const hasProtected = typeof protectedHostsPattern === "function" && Boolean(protectedHostsPattern());
    if (!hasProtected) return;
    await injectInTab(message.tabId, { target: { tabId: message.tabId, allFrames: true }, func: () => true });
    await reachField(message, callPage(message.tabId, "focusedSite"));
  };
}

// Num campo com limite, o texto vai em pedaços do tamanho que cabe: se for um código dividido em caixas, a página passa o foco
// para a seguinte a cada uma que enche. Se o foco fica no campo cheio, o resto vai de uma vez, e o Chrome corta o excesso.
async function typeInto(message, text, maxLength, guard) {
  const type = (part) => cdpType(message.tabId, part, Boolean(message.humanLike), guardFocus(message, guard));
  let rest = text;
  while (maxLength > 0) {
    const { room } = await reachField(message, callUntilSettled(message, "roomToType", {}, focusLimitMs));
    if (room === null || room >= rest.length) break;
    // Um emoji ocupa dois lugares, e a metade dele viraria outro caractere.
    const part = rest.slice(0, room).replace(/[\uD800-\uDBFF]$/, "");
    if (!part) break;
    await type(part);
    rest = rest.slice(part.length);
  }
  return { ...(await type(rest)), size: text.length };
}

function locateField(message) {
  const { ref, selector, placeholder } = message;
  return reachField(message, findTarget(message, "locateField", { ref, selector, placeholder }));
}

// O texto só sai depois de confirmar que o foco está no campo: senão apagaria e digitaria em outro lugar.
// Um campo coberto recebe o foco sem clique.
async function focusField(message, field, guard, mayPick) {
  const isOnTarget = async () => (await checkTarget(message, field)).isOnTarget;
  if (!field.obscuredBy) await cdpClick(message.tabId, field.x, field.y, {}, guard, isOnTarget);
  return reachField(message, callUntilSettled(message, "focusTarget", { mayPick }, focusLimitMs));
}

// Sem valor, recusa: preencher com vazio apagaria o campo sem ninguém ter pedido.
function valueRequired(tabId) {
  return { error: "value-required", tabId, hint: "passe o valor, ou \"\" para esvaziar o campo" };
}

async function fillField(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (message.value === undefined) return valueRequired(tab.id);
  await focusIfRequested(tab, message.focus);
  const guard = await startActing(message, tab.id);
  const { typable, ...field } = await locateField(message);
  await waitForCursor(message, field.durationMs);
  const value = String(message.value ?? "");
  // Data, cor, select e afins não recebem texto digitado: o valor vai direto.
  const typed = typable && await tryCdp(message, tab.id, async () => {
    const { isPicked, maxLength } = await focusField(message, field, guard, true);
    if (isPicked) return null;
    await replaceText(message, value, maxLength, guard);
    // O texto já entrou; se a página saiu do ar logo depois, só não dá para dizer como ele ficou.
    return { value: await callPage(tab.id, "typedValue").catch(() => null) };
  });
  const outcome = typed || await actInPage(guard, tab.id, "fillTarget", value);
  return { tabId: tab.id, cdp: Boolean(typed), ...field, ...outcome };
}

// O texto digitado substitui a seleção. Para esvaziar, Backspace; menos no campo que já está vazio:
// num de etiquetas, ele apagaria a última etiqueta.
async function replaceText(message, value, maxLength, guard) {
  const { tabId } = message;
  await guardFocus(message, guard)();
  await cdpSelectAll(tabId);
  if (value) {
    await typeInto(message, value, maxLength, guard);
  } else if ((await callPage(tabId, "typedValue")) !== "") {
    await guard();
    await cdpKey(tabId, "Backspace", 0);
  }
}

async function pressKey(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  const keyName = String(message.key || "Enter");
  const repeatCount = Number(message.repeat) || 1;
  const guard = await startActing(message, tab.id);
  const label = "Tecla · " + keyName + (repeatCount > 1 ? " ×" + repeatCount : "");
  await requireAllowedPlace(message, (await callPage(tab.id, "showLabel", label).catch(() => null)) || {});
  const modifiers = message.modifiers ?? message.modifierKeys;
  const keyResult = await tryCdp(message, tab.id, () => cdpKeys(tab.id, keyName, message.repeat, modifiers, guardFocus(message, guard)));
  return { tabId: tab.id, ...(keyResult || await actInPage(guard, tab.id, "syntheticKey", message.selector || "", keyName)) };
}

async function uploadFiles(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!hasCdp()) return { error: "cdp-unavailable" };
  const files = Array.isArray(message.files)
    ? message.files.map(String)
    : (message.file ? [String(message.file)] : []);
  if (!files.length) return { error: "file-required" };
  const checkSite = (url) => requireAllowedSite(message.action, tab.id, url);
  const res = await cdpUpload(tab.id, message.selector || 'input[type="file"]', files, message.ref || "", checkSite);
  return { tabId: tab.id, ...res };
}

const scrollDirections = {
  down: { vector: [0, 1], arrow: "↓" },
  up: { vector: [0, -1], arrow: "↑" },
  right: { vector: [1, 0], arrow: "→" },
  left: { vector: [-1, 0], arrow: "←" }
};

async function scrollPage(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const { ref, selector, x, y, deltaY, pointX, pointY } = message;
  const direction = scrollDirections[String(message.direction || "").toLowerCase()];
  const step = 100 * (Number(message.amount) || 3);
  const data = await callPage(tab.id, "scroll", {
    ref: ref || "",
    selector: selector || "",
    offset: direction ? direction.vector.map((side) => side * step) : null,
    arrow: direction ? direction.arrow : "",
    point: typeof pointX === "number" && typeof pointY === "number" ? [pointX, pointY] : null,
    x,
    y,
    deltaY: Number(deltaY) || 0
  });
  return { tabId: tab.id, ...(data || { error: "no-response" }) };
}

function waitForPaint(tabId, checkStability, directCapture) {
  return runInTab(
    tabId,
    async (limitMs, checkStability, directCapture) => {
      const within = async (promise, ms) => {
        let timer;
        const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
        try {
          return await Promise.race([promise, timeout]);
        } finally {
          clearTimeout(timer);
        }
      };
      const inView = (element) => {
        const r = element.getBoundingClientRect();
        return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
      };
      const images = Array.from(document.images).filter(inView);
      const decoding = images.map((image) => image.decode().then(() => true, () => false));
      const decoded = await within(Promise.all(decoding), limitMs);
      const settled = () => document.readyState === "complete" && document.fonts.status === "loaded"
        && !document.getAnimations().some((animation) => animation.pending || animation.playState === "running");
      const canCompact = directCapture && decoded?.every(Boolean) && settled()
        && !document.querySelector("video, canvas, iframe, object, embed, svg animate, svg animateTransform")
        && Array.from(document.images).every((image) => image.complete && image.naturalWidth
          && /\.(?:jpe?g|png|ico)(?:[?#]|$)|^data:image\/(?:jpeg|png);/i.test(image.currentSrc));
      if (canCompact && !checkStability) return { stable: true, compact: true };
      let changed = false;
      const painted = new Promise((resolve) => requestAnimationFrame(() => {
        if (canCompact && !changed && settled()) resolve(true);
        else requestAnimationFrame(() => resolve(true));
      }));
      if (!checkStability || !decoded || !decoded.every(Boolean)) {
        await painted;
        return false;
      }
      const observer = new MutationObserver(() => { changed = true; });
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      const ready = await within(painted, limitMs + 500);
      observer.disconnect();
      const stable = ready && !changed && settled()
        && !images.some((image) => /\.gif(?:[?#]|$)|^data:image\/gif/i.test(image.currentSrc))
        && !Array.from(document.querySelectorAll("video, canvas, iframe, object, embed")).some(inView);
      return { stable, compact: stable && canCompact };
    },
    [paintSettleLimitMs, checkStability, directCapture]
  ).catch(() => false);
}

const inCaptureOrder = createQueue();

// Sem o depurador, o Chrome só fotografa a aba da frente. Trazer a aba, fotografar e devolver a anterior é uma coisa só: com
// dois prints ao mesmo tempo, um sairia com a imagem do outro.
function captureInFront({ id, windowId }) {
  return inCaptureOrder(async () => {
    const [previousTab] = await chrome.tabs.query({ active: true, windowId });
    const isBehind = !previousTab || previousTab.id !== id;
    if (isBehind) await chrome.tabs.update(id, { active: true });
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
      return dataUrl.replace(/^data:image\/png;base64,/, "");
    } finally {
      if (isBehind && previousTab) await chrome.tabs.update(previousTab.id, { active: true }).catch(() => {});
    }
  });
}

async function screenshotTab(message) {
  const hasRegion = message.region && message.region.length !== 0;
  if (hasRegion && !isValidRegion(message.region)) {
    return { error: "invalid-region", hint: "use x0,y0,x1,y1 em pixels de CSS, com x1 > x0 e y1 > y0" };
  }
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  await focusIfRequested(tab, message.focus);
  await chrome.tabs.sendMessage(tab.id, { action: "cursor-capture-start" }).catch(() => {});
  let base64 = "";
  let usedCdp = false;
  let dimensions = {};
  try {
    if (message.delayMs) await sleep(Number(message.delayMs) || 0);
    const useCdp = usesCdp(message);
    const options = screenshotOptions(message);
    const session = useCdp && message.file && !message.context?.inBatch && options.format === "png" && cdpSessions.get(tab.id);
    const directCapture = Boolean(session && !session.inFlight.size && Date.now() - session.lastNetworkActivity >= frameQuietMs);
    const paint = await Promise.race([
      waitForPaint(tab.id, useCdp && !message.fullPage, directCapture),
      sleep(paintSettleLimitMs + 500)
    ]);
    if (useCdp) {
      const shot = await cdpScreenshot(tab.id, Boolean(message.fullPage), options, paint?.stable);
      base64 = shot.imageBase64 || "";
      if (!base64) return { error: "screenshot-no-response", tabId: tab.id };
      dimensions = { format: shot.format, width: shot.width, height: shot.height, resize: shot.resize };
      if (directCapture && paint?.compact) dimensions.compactPng = true;
      usedCdp = true;
    } else {
      base64 = await captureInFront(tab);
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
  const guard = await startActing(message, tab.id);
  const fieldSpec = { selector: message.selector, selectField: message.field || message.placeholder };
  const field = await locateAndClick(message, fieldSpec, "Abrindo seletor", {}, guard);
  if (field.error === "element-not-found") return { error: "select-not-found" };
  if (field.error) return field;
  const ready = await callPage(tab.id, "selectReady", option, Boolean(message.search)).catch(() => false);
  if (!ready) await sleep(280);
  if (message.search) await searchOption(message, option, field.cdp, guard);
  const chosen = await locateAndClick(message, { option }, "Selecionando", {}, guard);
  // Sem a opção, a lista aberta ficaria por cima do resto da página.
  if (chosen.error || !message.keepOpen) await closeOpenSelect(tab.id);
  return chosen.error ? chosen : { tabId: tab.id, cdp: field.cdp, option: chosen.text };
}

// Uma lista sem busca não tem onde escrever, mas mostra as opções todas; segue sem filtrar.
async function searchOption(message, option, cdp, guard) {
  const place = await callUntilSettled(message, "useFocusedField", { text: option }, focusLimitMs);
  if (!place || place.error) return;
  await requireAllowedPlace(message, place);
  if (cdp) {
    await cdpType(message.tabId, option, false, guardFocus(message, guard));
  } else {
    await actInPage(guard, message.tabId, "appendText", option);
  }
  await sleep(300);
}

async function closeOpenSelect(tabId) {
  const isOpen = () => runInTab(tabId, () => Boolean(document.querySelector(".ant-select-open"))).catch(() => false);
  if (!(await isOpen())) return;
  await sleep(120);
  // Com a lista já fechada, o Escape iria para o modal em volta e fecharia o formulário.
  if (!(await isOpen())) return;
  if (hasCdp()) await cdpKey(tabId, "Escape", 0).catch(() => {});
  await runInTab(tabId, () => {
    const openSelectInput = document.querySelector(".ant-select-open input");
    if (openSelectInput) {
      openSelectInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true }));
      openSelectInput.blur();
    }
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  }).catch(() => {});
}

async function readToastsInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  const data = await runInTab(tab.id, () => {
    const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const types = { error: "error", danger: "error", warning: "warning", success: "success" };
    // Só as marcas dizem o tipo; a palavra "error" no texto do aviso não.
    const typeIn = (markup) => {
      const tags = String(markup || "").replace(/>[^<]*/g, ">").toLowerCase();
      return types[Object.keys(types).find((word) => tags.includes(word))] || "info";
    };
    const matchList = [];
    for (const el of document.querySelectorAll(".ant-notification-notice")) {
      const title = clean(el.querySelector(".ant-notification-notice-message")?.textContent);
      const description = clean(el.querySelector(".ant-notification-notice-description")?.textContent);
      matchList.push({ origin: "notification", type: typeIn(el.className), title, description });
    }
    for (const el of document.querySelectorAll(".ant-message-notice")) {
      const text = clean(el.textContent);
      if (text) matchList.push({ origin: "message", type: typeIn(el.innerHTML), title: text, description: "" });
    }
    // Os das outras bibliotecas se anunciam como alerta ou status e flutuam; um alerta fixo no meio da página não flutua.
    // Os de 1 px são recados para leitor de tela.
    const announced = '[role="alert"], [role="status"], [data-sonner-toast]';
    const isFloating = (el) => Boolean(el) && (window.getComputedStyle(el).position === "fixed" || isFloating(el.parentElement));
    const isShown = (el) => {
      const { width, height } = el.getBoundingClientRect();
      return width > 1 && height > 1 && window.getComputedStyle(el).visibility !== "hidden";
    };
    for (const el of document.querySelectorAll(announced)) {
      const isRepeated = el.closest(".ant-notification-notice, .ant-message-notice") || (el.parentElement && el.parentElement.closest(announced));
      const text = clean(el.innerText);
      if (text && !isRepeated && isShown(el) && isFloating(el)) {
        matchList.push({ origin: "alert", type: typeIn(el.outerHTML), title: text, description: "" });
      }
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
  const context = message.context || {};
  context.inBatch = true;
  const results = [];
  let batchTabId = message.tabId;
  let error = "";
  let failed = 0;
  const summary = () => ({ tabId: batchTabId, executed: results.length, total: steps.length, ...(failed ? { failed } : {}), results: results.slice() });
  for (const step of steps) {
    // Se o prazo vencer no meio, a resposta ainda diz quais passos já foram feitos.
    context.progress = summary();
    if (context.expired) {
      error = "timed-out-in-extension";
      break;
    }
    if (results.length && context.isWanted && !(await context.isWanted())) {
      error = "client-gone";
      break;
    }
    const stepAction = step && typeof step.action === "string" ? step.action : "";
    let output;
    if (!stepAction || stepAction === "batch" || stepAction === "reload") {
      output = { error: "invalid-step" };
    } else {
      const command = { groupName: message.groupName, anyTab: message.anyTab, ...step };
      command.tabId ??= batchTabId;
      if (command.onDialog === undefined && message.onDialog !== undefined) {
        command.onDialog = message.onDialog;
        command.promptText ??= message.promptText;
      }
      output = (await handle(command, context).catch(replyFor)) || { error: "no-response" };
    }
    results.push({ action: stepAction, ...output });
    batchTabId ??= output.tabId;
    if (output.error) failed += 1;
    if (output.error && message.continueOnError !== true) {
      error = "step " + results.length + " (" + stepAction + "): " + output.error;
      break;
    }
  }
  return error ? { error: error, ...summary() } : { ok: true, ...summary() };
}

async function runJsInTab(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!hasCdp()) return { error: "cdp-unavailable" };
  const protectedPattern = typeof protectedHostsPattern === "function" ? protectedHostsPattern() : "";
  const res = await cdpEvaluate(tab.id, String(message.code || message.text || ""), protectedPattern);
  if (res.refusedHost) throw hostProtected(tab.id, res.refusedHost);
  return { tabId: tab.id, ...res };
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
  const data = await callPage(tab.id, "mainText", Number(message.maxText) || 0);
  return { tabId: tab.id, ...(data || { error: "read-failed" }) };
}

async function setFieldValue(message) {
  const tab = await resolveTab(message.tabId, message.groupName);
  if (!tab) return { error: "no-tab" };
  if (!message.ref) return { error: "ref-required" };
  if (message.value === undefined) return valueRequired(tab.id);
  const pointed = await locateAndAnimate(message, { ref: message.ref }, true, "Preenchendo");
  if (pointed && pointed.error === "ref-not-found") return { tabId: tab.id, ...pointed };
  const data = await callPage(tab.id, "setValue", String(message.ref), message.value ?? "");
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
  await waitForTabLoad(tab.id, waitLimit(message, 15000), true);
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
    return openInGroup(homeUrl, defaultGroupName, { focus: true });
  }
  await chrome.tabGroups.update(group.id, { collapsed: false });
  const tabs = await chrome.tabs.query({ groupId: group.id });
  if (!tabs.length) {
    return openInGroup(homeUrl, group.title || defaultGroupName, { focus: true });
  }
  const lastItem = tabs[tabs.length - 1];
  await chrome.tabs.update(lastItem.id, { active: true });
  await chrome.windows.update(group.windowId, { focused: true });
  return { windowId: group.windowId, tabId: lastItem.id, groupId: group.id, title: group.title };
}
