const cdpProtocolVersion = "1.3";
const cdpEventLimit = 250;
const responseBodyLimit = 16000;
const cdpSessions = new Map();

const cdpKeyMap = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", vk: 27, text: "" },
  Tab: { key: "Tab", code: "Tab", vk: 9, text: "" },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8, text: "" },
  Delete: { key: "Delete", code: "Delete", vk: 46, text: "" },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40, text: "" },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38, text: "" },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37, text: "" },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39, text: "" },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
  PageUp: { key: "PageUp", code: "PageUp", vk: 33, text: "" },
  PageDown: { key: "PageDown", code: "PageDown", vk: 34, text: "" },
  End: { key: "End", code: "End", vk: 35, text: "" },
  Home: { key: "Home", code: "Home", vk: 36, text: "" }
};

for (let fKey = 1; fKey <= 12; fKey += 1) {
  cdpKeyMap["F" + fKey] = { key: "F" + fKey, code: "F" + fKey, vk: 111 + fKey, text: "" };
}

const keyAliases = {
  return: "Enter",
  esc: "Escape",
  space: "Space",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  del: "Delete",
  pgup: "PageUp",
  pgdn: "PageDown"
};

const modifierBits = { alt: 1, option: 1, opt: 1, command: 4, ctrl: 2, control: 2, meta: 4, cmd: 4, win: 4, windows: 4, shift: 8 };
const shiftBit = modifierBits.shift;
// Pelo CDP o Chrome não traduz atalhos de edição (no macOS, nenhum); o comando precisa ir junto da tecla.
const editingCommands = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo" };
// O teclado americano, do qual saem os códigos das teclas: o que shift faz com cada uma e o code e o keyCode da pontuação.
const plainCharacters = "`1234567890-=[]\\;',./";
const shiftedCharacters = "~!@#$%^&*()_+{}|:\"<>?";
const punctuationKeys = {
  "`": ["Backquote", 192], "-": ["Minus", 189], "=": ["Equal", 187], "[": ["BracketLeft", 219], "]": ["BracketRight", 221], "\\": ["Backslash", 220],
  ";": ["Semicolon", 186], "'": ["Quote", 222], ",": ["Comma", 188], ".": ["Period", 190], "/": ["Slash", 191]
};
const mouseMoveWaitMs = 60;
const dragMovesLimitMs = 5000;
const humanTypingLimitMs = 12000;
// O código que a tecla tem num teclado virtual, que entrega o texto pronto em vez de uma tecla por letra.
const virtualKey = { key: "Unidentified", windowsVirtualKeyCode: 229 };
const refusedHostMark = "ghostab-protected-host:";
const consoleAllLimit = 500;
const maxImageSide = 16000;
const resizeTimeoutMs = 2500;
const blockingResourceTypes = new Set(["Document", "XHR", "Fetch", "Script", "Stylesheet"]);
const captureTimeoutMs = 8000;
const fastPngBase64Limit = 24 * 1024 * 1024;
const firstFrameTimeoutMs = 1500;
const frameSettleMs = 200;
const frameQuietMs = 50;

function sumModifiers(value) {
  if (typeof value === "number") return value;
  return String(value || "")
    .toLowerCase()
    .split("+")
    .reduce((sum, part) => sum | (modifierBits[part.trim()] || 0), 0);
}

function parseKey(text) {
  const raw = String(text || "Enter");
  const parts = raw.length > 1 ? raw.split("+").map((part) => part.trim()).filter(Boolean) : [raw];
  const lastItem = parts.pop() || "Enter";
  const mappedName = Object.keys(cdpKeyMap).find((name) => name.toLowerCase() === lastItem.toLowerCase());
  return {
    name: mappedName || keyAliases[lastItem.toLowerCase()] || lastItem,
    modifiers: sumModifiers(parts.join("+"))
  };
}

function pushCapped(matchList, item, limit) {
  matchList.push(item);
  if (matchList.length > (limit || cdpEventLimit)) matchList.shift();
}

function recordConsole(session, item, severe) {
  pushCapped(session.consoleAll, item, consoleAllLimit);
  if (severe) pushCapped(session.console, item);
}

const secretNames = "(?:(?:access|refresh|id|auth|session)[_-]?token|token|password|passwd|senha|(?:client[_-]?)?secret|api[_-]?key|authorization)";
const secretJsonField = new RegExp('("' + secretNames + '"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"', "gi");
const secretEscapedJsonField = new RegExp('(\\\\"' + secretNames + '\\\\"\\s*:\\s*)\\\\"(?:[^"\\\\]|\\\\\\\\(?:\\\\["\\\\]|[^"\\\\]))*\\\\"', "gi");
const secretUrlParam = new RegExp("([?&#]" + secretNames + "=)[^&#\\s\"'\\\\]+", "gi");

function maskSecrets(text) {
  return String(text || "")
    .replace(secretJsonField, '$1"(hidden)"')
    .replace(secretEscapedJsonField, '$1\\"(hidden)\\"')
    .replace(secretUrlParam, "$1(hidden)")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1(hidden)");
}

function cdpArgText(arg) {
  if (!arg) return "";
  if (Object.prototype.hasOwnProperty.call(arg, "value") && arg.value !== undefined) {
    return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
  }
  if (arg.description) return String(arg.description);
  return String(arg.type || "");
}

function createEmptySession() {
  return {
    console: [],
    consoleAll: [],
    network: [],
    networkById: new Map(),
    inFlight: new Map(),
    lastNetworkActivity: Date.now(),
    lastUsedAt: Date.now(),
    dialogs: []
  };
}

// O onDialog vale para uma aba só e até o comando seguinte nela, mesmo que a depuração seja solta no meio.
const dialogPolicyByTab = new Map();

function setDialogPolicy(tabId, message) {
  if (message.onDialog === "accept") {
    dialogPolicyByTab.set(tabId, { promptText: String(message.promptText || "") });
  } else {
    dialogPolicyByTab.delete(tabId);
  }
}

// Muda a cada navegação da aba: um ponto medido na página anterior não pode ser clicado na seguinte.
const navigationsByTab = new Map();

function pageMark(tabId) {
  return navigationsByTab.get(tabId) || 0;
}

function notifyCdpChange() {
  if (typeof onCdpChange === "function") {
    try {
      onCdpChange();
    } catch (error) {}
  }
}

function sendCdp(tabId, method, params) {
  const session = cdpSessions.get(tabId);
  if (session) session.lastUsedAt = Date.now();
  return chrome.debugger.sendCommand({ tabId }, method, params || {});
}

const attachingSessions = new Map();
const detachingSessions = new Map();

function ensureCdp(tabId) {
  if (!chrome.debugger) return Promise.reject(new Error("debugger-unavailable"));
  if (attachingSessions.has(tabId)) return attachingSessions.get(tabId);
  const existing = cdpSessions.get(tabId);
  if (existing) return Promise.resolve(existing);
  const attaching = attachCdp(tabId).finally(() => attachingSessions.delete(tabId));
  attachingSessions.set(tabId, attaching);
  return attaching;
}

async function attachCdp(tabId) {
  // Anexar com uma soltura em curso daria "já anexado", e a sessão nova morreria quando ela terminasse.
  await detachingSessions.get(tabId);
  try {
    await chrome.debugger.attach({ tabId }, cdpProtocolVersion);
  } catch (error) {
    const msg = String(error && error.message ? error.message : error);
    if (!/already attached/i.test(msg)) {
      throw error;
    }
  }
  const session = createEmptySession();
  cdpSessions.set(tabId, session);
  notifyCdpChange();
  try {
    await Promise.all([
      sendCdp(tabId, "Runtime.enable"),
      sendCdp(tabId, "Log.enable"),
      sendCdp(tabId, "Network.enable"),
      sendCdp(tabId, "Page.enable"),
      sendCdp(tabId, "DOM.enable"),
      sendCdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {})
    ]);
  } catch (error) {
    cdpSessions.delete(tabId);
    notifyCdpChange();
    throw error;
  }
  return session;
}

async function detachCdp(tabId) {
  if (!chrome.debugger) return { detached: false };
  const existed = cdpSessions.has(tabId);
  cdpSessions.delete(tabId);
  notifyCdpChange();
  const detaching = chrome.debugger.detach({ tabId }).then(() => true, () => false);
  detachingSessions.set(tabId, detaching);
  const detached = await detaching;
  if (detachingSessions.get(tabId) === detaching) detachingSessions.delete(tabId);
  return detached ? { detached, tabId } : { detached, existed, tabId };
}

// Pula as abas em que isBusy diz que há um comando em andamento: soltá-las o cortaria no meio.
async function detachAllCdp(isBusy = () => false) {
  const ids = Array.from(cdpSessions.keys());
  const busyTabs = [];
  let detachedCount = 0;
  for (const id of ids) {
    if (isBusy(id)) {
      busyTabs.push(id);
      continue;
    }
    const res = await detachCdp(id);
    if (res && res.detached) detachedCount += 1;
  }
  notifyCdpChange();
  return { ok: true, detachedCount, total: ids.length, ...(busyTabs.length ? { busyTabs } : {}) };
}

async function cdpWaitForNetworkIdle(tabId, idleMs, timeoutMs, context) {
  const session = await ensureCdp(tabId);
  const idleWindowMs = Math.max(200, Number(idleMs) || 500);
  const limit = Math.max(1000, Number(timeoutMs) || 12000);
  const start = Date.now();
  while (Date.now() - start < limit) {
    stopIfExpired(context);
    const noneInFlight = session.inFlight.size === 0;
    const idleFor = Date.now() - session.lastNetworkActivity;
    if (noneInFlight && idleFor >= idleWindowMs) {
      return { ok: true, idleMs: idleFor, networkCount: session.network.length };
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return {
    ok: false,
    error: "network-timeout",
    inFlight: session.inFlight.size,
    networkCount: session.network.length
  };
}

function cdpMoveMouse(tabId, x, y, button, modifiers, limitMs = mouseMoveWaitMs) {
  const dispatch = sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: button || "none",
    modifiers: modifiers || 0
  }).catch(() => {});
  return Promise.race([dispatch, new Promise((resolve) => setTimeout(resolve, limitMs))]);
}

// Nas funções abaixo, guard é esperada antes de cada gesto e lança quando ele não pode mais ser dado (ver startActing).
// Em cdpClick, isOnTarget diz se o alvo continua no ponto com o ponteiro já em cima dele; se não, nada é clicado.
async function cdpClick(tabId, x, y, options, guard, isOnTarget = () => true) {
  await ensureCdp(tabId);
  const button = options.button === "right" ? "right" : "left";
  const clickCount = Math.max(1, Math.min(3, Number(options.clickCount) || 1));
  const modifiers = sumModifiers(options.modifiers);
  await cdpMoveMouse(tabId, x, y, "none", modifiers);
  for (let count = 1; count <= clickCount; count += 1) {
    await guard();
    if (count === 1 && !(await isOnTarget())) return { ok: false };
    await sendCdp(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: button,
      clickCount: count,
      modifiers
    });
    await sendCdp(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: button,
      clickCount: count,
      modifiers
    });
  }
  return { ok: true, cdp: true, x, y, button, clickCount, doubleClick: clickCount === 2 };
}

async function cdpHover(tabId, x, y) {
  await ensureCdp(tabId);
  await cdpMoveMouse(tabId, x, y, "none", 0);
  return { ok: true, cdp: true, x, y };
}

async function cdpDrag(tabId, x1, y1, x2, y2, guard) {
  await ensureCdp(tabId);
  await cdpMoveMouse(tabId, x1, y1, "none", 0);
  await guard();
  await sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: x1,
    y: y1,
    button: "left",
    clickCount: 1
  });
  // O arraste começa quando a página trata um destes movimentos. Mandar os seguintes, ou soltar o botão, antes disso
  // deixaria o arraste preso.
  const deadline = Date.now() + dragMovesLimitMs;
  const steps = 10;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
    const limitMs = Math.max(mouseMoveWaitMs, deadline - Date.now());
    await cdpMoveMouse(tabId, Math.round(x1 + (x2 - x1) * u), Math.round(y1 + (y2 - y1) * u), "left", 0, limitMs);
  }
  await sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: x2,
    y: y2,
    button: "left",
    clickCount: 1
  });
  return { ok: true, cdp: true, x1, y1, x2, y2 };
}

// As duas teclas em volta avisam a página que reage a keydown e keyup, como um filtro que procura a cada letra.
async function insertText(tabId, text, guard) {
  await guard();
  await sendCdp(tabId, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...virtualKey });
  await sendCdp(tabId, "Input.insertText", { text });
  await sendCdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...virtualKey });
}

async function cdpType(tabId, text, humanLike, guard) {
  await ensureCdp(tabId);
  const value = String(text ?? "");
  if (!humanLike || value.length <= 1) {
    await insertText(tabId, value, guard);
    return { ok: true, cdp: true, size: value.length };
  }
  const startedAt = Date.now();
  const letters = Array.from(value);
  for (const [index, letter] of letters.entries()) {
    // Um texto longo não caberia no prazo do comando: o que passar deste tempo vai de uma vez.
    if (Date.now() - startedAt >= humanTypingLimitMs) {
      await insertText(tabId, letters.slice(index).join(""), guard);
      break;
    }
    await insertText(tabId, letter, guard);
    await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 35));
  }
  return { ok: true, cdp: true, size: value.length, humanLike: true };
}

// O code e o keyCode da tecla que escreve o caractere: "?" sai da mesma que "/".
function physicalKey(character) {
  const plain = plainCharacters[shiftedCharacters.indexOf(character)] || character;
  if (punctuationKeys[plain]) return punctuationKeys[plain];
  const isLetter = /^[a-z]$/i.test(plain);
  if (!isLetter && !/^[0-9]$/.test(plain)) return ["", 0];
  return [(isLetter ? "Key" : "Digit") + plain.toUpperCase(), plain.toUpperCase().charCodeAt(0)];
}

function withShift(character) {
  return shiftedCharacters[plainCharacters.indexOf(character)] || character.toUpperCase();
}

function describeKey(name, modifiers) {
  if (cdpKeyMap[name]) return cdpKeyMap[name];
  if (name.length !== 1) return { key: name, code: name, vk: 0, text: "" };
  const character = modifiers & shiftBit ? withShift(name) : name;
  const [code, vk] = physicalKey(name);
  return { key: character, code, vk, text: character };
}

function editingCommandFor(name, modifiers) {
  const withoutShift = modifiers & ~shiftBit;
  if (withoutShift !== modifierBits.ctrl && withoutShift !== modifierBits.meta) return "";
  const command = editingCommands[name.toLowerCase()] || "";
  if (!(modifiers & shiftBit)) return command;
  return command === "undo" ? "redo" : "";
}

async function cdpKey(tabId, key, modifiers) {
  await ensureCdp(tabId);
  const name = String(key || "Enter");
  const mods = Number(modifiers) || 0;
  const info = describeKey(name, mods);
  const typesText = Boolean(info.text) && (mods & ~shiftBit) === 0;
  const command = editingCommandFor(name, mods);
  await sendCdp(tabId, "Input.dispatchKeyEvent", {
    type: typesText ? "keyDown" : "rawKeyDown",
    key: info.key,
    code: info.code,
    windowsVirtualKeyCode: info.vk,
    nativeVirtualKeyCode: info.vk,
    modifiers: mods,
    text: typesText ? info.text : "",
    ...(command ? { commands: [command] } : {})
  });
  await sendCdp(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: info.key,
    code: info.code,
    windowsVirtualKeyCode: info.vk,
    nativeVirtualKeyCode: info.vk,
    modifiers: mods
  });
  return { ok: true, cdp: true, key: info.key };
}

// Nos editores do macOS quem seleciona tudo é cmd+A; ctrl+A leva ao começo da linha.
function cdpSelectAll(tabId) {
  return cdpKey(tabId, "a", /mac/i.test(navigator.userAgent) ? modifierBits.meta : modifierBits.ctrl);
}

async function cdpKeys(tabId, text, repeat, modifiersExtras, guard) {
  const names = String(text || "Enter").split(/\s+/).filter(Boolean);
  const sequence = (names.length ? names : ["Space"]).map(parseKey);
  const times = Math.max(1, Math.min(100, Number(repeat) || 1));
  for (let pass = 0; pass < times; pass += 1) {
    for (const item of sequence) {
      await guard();
      await cdpKey(tabId, item.name, item.modifiers | sumModifiers(modifiersExtras));
    }
  }
  return { ok: true, cdp: true, key: sequence.map((item) => item.name).join(" "), times };
}

// Com replMode o Chrome aceita await no topo, mas não espera uma Promise devolvida pela expressão.
// A função async espera tanto Promise quanto objetos com then, como as Promises trocadas pelo zone.js.
async function evaluateToValue(tabId, code) {
  const evaluated = await sendCdp(tabId, "Runtime.evaluate", {
    expression: String(code || ""),
    awaitPromise: true,
    replMode: true,
    userGesture: true
  });
  const objectId = evaluated && evaluated.result && evaluated.result.objectId;
  if (!objectId || evaluated.exceptionDetails) return evaluated;
  try {
    return await sendCdp(tabId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: "async function () { return this; }",
      awaitPromise: true,
      returnByValue: true
    });
  } finally {
    sendCdp(tabId, "Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

// O Chrome segura o comando enquanto a aba navega e o entrega à página nova. A checagem do host vai junto com o
// código porque, feita antes, ainda veria a página que está saindo.
function codeUnlessProtected(code, protectedPattern) {
  if (!protectedPattern) return code;
  return "if (/" + protectedPattern + "/.test(location.hostname)) throw " + JSON.stringify(refusedHostMark) + " + location.hostname; " + code;
}

async function cdpEvaluate(tabId, code, protectedPattern) {
  await ensureCdp(tabId);
  const res = await evaluateToValue(tabId, codeUnlessProtected(code, protectedPattern));
  const detail = res && res.exceptionDetails;
  if (detail) {
    const thrown = String((detail.exception && detail.exception.value) || "");
    if (thrown.startsWith(refusedHostMark)) return { refusedHost: thrown.slice(refusedHostMark.length) };
    const message = (detail.exception && detail.exception.description) || detail.text || "js-error";
    return { error: "js-exception", message: maskSecrets(String(message)).slice(0, 2000) };
  }
  const result = (res && res.result) || {};
  const hasValue = Object.prototype.hasOwnProperty.call(result, "value");
  const raw = hasValue ? result.value : (result.description || result.type || null);
  const text = maskSecrets(typeof raw === "string" ? raw : JSON.stringify(raw === undefined ? null : raw));
  if (text.length > responseBodyLimit) {
    return { ok: true, type: result.type || "", truncated: true, text: text.slice(0, responseBodyLimit) };
  }
  if (typeof raw === "string") return { ok: true, type: "string", value: text };
  try {
    return { ok: true, type: result.type || "", value: JSON.parse(text) };
  } catch (error) {
    return { ok: true, type: result.type || "", text };
  }
}

async function cdpUpload(tabId, selector, files, ref, checkSite) {
  await ensureCdp(tabId);
  if (ref) {
    const found = await sendCdp(tabId, "Runtime.evaluate", {
      expression: "window.__ghostabPage ? window.__ghostabPage.byRef(" + JSON.stringify(String(ref)) + ") : null"
    });
    const objectId = found && found.result ? found.result.objectId : "";
    if (!objectId) return { error: "ref-not-found" };
    await sendCdp(tabId, "DOM.setFileInputFiles", { objectId, files: files });
    return { ok: true, cdp: true, ref, files };
  }
  const doc = await sendCdp(tabId, "DOM.getDocument", { depth: 0 });
  checkSite(doc.root.documentURL);
  const target = await sendCdp(tabId, "DOM.querySelector", {
    nodeId: doc.root.nodeId,
    selector: selector || 'input[type="file"]'
  });
  if (!target || !target.nodeId) {
    return { error: "file-input-not-found" };
  }
  await sendCdp(tabId, "DOM.setFileInputFiles", {
    nodeId: target.nodeId,
    files: files
  });
  return { ok: true, cdp: true, nodeId: target.nodeId, files };
}

function base64ToBytes(base64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function cdpScreencastFrame(tabId, screencastParams, settle) {
  const settleMs = (settle && settle.settleMs) || frameSettleMs;
  const quietMs = (settle && settle.quietMs) || frameQuietMs;
  const session = await ensureCdp(tabId);
  let latest = null;
  let signalFrame = null;
  session.onFrame = (frame) => {
    latest = frame;
    if (signalFrame) signalFrame();
  };
  const nextFrame = (limitMs) => new Promise((resolve) => {
    const timer = setTimeout(() => {
      signalFrame = null;
      resolve(false);
    }, limitMs);
    signalFrame = () => {
      clearTimeout(timer);
      signalFrame = null;
      resolve(true);
    };
  });
  try {
    const firstFrame = nextFrame(firstFrameTimeoutMs);
    await sendCdp(tabId, "Page.startScreencast", screencastParams || { format: "png", everyNthFrame: 1 });
    if (!(await firstFrame)) return "";
    if (!settle?.stable || session.inFlight.size || Date.now() - session.lastNetworkActivity < quietMs) {
      const deadline = Date.now() + settleMs;
      while (Date.now() < deadline && await nextFrame(quietMs)) {
        continue;
      }
    }
    return latest && latest.data ? latest.data : "";
  } finally {
    session.onFrame = null;
    sendCdp(tabId, "Page.stopScreencast").catch(() => {});
  }
}

// Sem recorte, o Chrome mede a página sem contar o zoom do navegador: em 125% a imagem perdia a parte de baixo e a da direita.
async function wholePageClip(tabId) {
  const [{ cssContentSize }, zoom] = await Promise.all([sendCdp(tabId, "Page.getLayoutMetrics"), chrome.tabs.getZoom(tabId)]);
  const { x, y, width, height } = cssContentSize;
  return { x: x * zoom, y: y * zoom, width: width * zoom, height: height * zoom, scale: 1 };
}

async function captureNativeImage(tabId, fullPage, stable, optimizeForSpeed) {
  if (!fullPage) {
    const frame = await cdpScreencastFrame(tabId, null, { stable }).catch(() => "");
    if (frame) return { imageBase64: frame, format: "png" };
  }
  const capture = async () => {
    const area = fullPage ? { captureBeyondViewport: true, clip: await wholePageClip(tabId) } : {};
    const params = { format: "png", ...area };
    if (fullPage && optimizeForSpeed) {
      const fast = await sendCdp(tabId, "Page.captureScreenshot", { ...params, optimizeForSpeed: true });
      if (fast?.data && fast.data.length <= fastPngBase64Limit) return fast;
    }
    return sendCdp(tabId, "Page.captureScreenshot", params);
  };
  const res = await Promise.race([
    capture(),
    new Promise((resolve) => setTimeout(() => resolve(null), captureTimeoutMs))
  ]);
  return { imageBase64: res && res.data ? res.data : "", format: "png" };
}

async function cdpScreenshot(tabId, fullPage, options, stable = false) {
  await ensureCdp(tabId);
  const config = options || {};
  const original = await captureNativeImage(tabId, Boolean(fullPage), stable, config.optimizeForSpeed);
  if (!original.imageBase64 || config.nativeResolution) return original;
  const dprResult = await sendCdp(tabId, "Runtime.evaluate", {
    expression: "window.devicePixelRatio",
    returnByValue: true
  }).catch(() => null);
  const dpr = Number(dprResult && dprResult.result && dprResult.result.value) || 1;
  const format = config.format === "jpeg" ? "jpeg" : "png";
  const scale = Math.max(0.1, Math.min(1, Number(config.scale) || 1));
  const region = Array.isArray(config.region) ? config.region : null;
  if (!region && format === "png" && scale === 1 && Math.abs(dpr - 1) < 0.01) return original;
  const plan = { dpr, format, scale, region, quality: Number(config.quality) || 0.8 };
  const resized = await Promise.race([
    resizeImage(original.imageBase64, plan).catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), resizeTimeoutMs))
  ]);
  return resized || { ...original, resize: "unavailable" };
}

async function resizeImage(base64, plan) {
  const bitmap = await createImageBitmap(new Blob([base64ToBytes(base64)], { type: "image/png" }));
  const region = plan.region;
  const crop = region
    ? {
      x: region[0] * plan.dpr,
      y: region[1] * plan.dpr,
      width: (region[2] - region[0]) * plan.dpr,
      height: (region[3] - region[1]) * plan.dpr
    }
    : { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
  const factor = (region ? 1 : 1 / plan.dpr) * plan.scale;
  const width = Math.max(1, Math.round(crop.width * factor));
  const height = Math.max(1, Math.round(crop.height * factor));
  if (width > maxImageSide || height > maxImageSide) {
    bitmap.close();
    return null;
  }
  const canvas = new OffscreenCanvas(width, height);
  const context2d = canvas.getContext("2d", { willReadFrequently: true });
  context2d.imageSmoothingQuality = "high";
  context2d.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  bitmap.close();
  const blob = await canvas.convertToBlob({
    type: plan.format === "jpeg" ? "image/jpeg" : "image/png",
    quality: plan.quality
  });
  return {
    imageBase64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())),
    format: plan.format,
    width,
    height
  };
}

function cdpReadConsole(tabId, clear, options) {
  const session = cdpSessions.get(tabId);
  if (!session) return null;
  const config = options || {};
  let items = Array.from(config.all || config.pattern ? session.consoleAll : session.console);
  if (config.pattern) {
    let regex;
    try {
      regex = new RegExp(String(config.pattern), "i");
    } catch (error) {
      return { available: true, source: "cdp", error: "invalid-pattern", total: 0, items: [] };
    }
    items = items.filter((item) => regex.test(item.text));
  }
  if (Number(config.limit) > 0) items = items.slice(-Number(config.limit));
  if (clear) {
    session.console.length = 0;
    session.consoleAll.length = 0;
  }
  return { available: true, source: "cdp", total: items.length, items };
}

function cdpReadNetwork(tabId, filter, clear) {
  const session = cdpSessions.get(tabId);
  if (!session) return null;
  let items = Array.from(session.network);
  if (filter) {
    const f = String(filter).toLowerCase();
    items = items.filter((i) => String(i.url || "").toLowerCase().includes(f));
  }
  if (clear) {
    session.network.length = 0;
    session.networkById.clear();
  }
  return { available: true, source: "cdp", total: items.length, items };
}

async function cdpResponseBody(tabId, requestId) {
  await ensureCdp(tabId);
  const res = await sendCdp(tabId, "Network.getResponseBody", {
    requestId: String(requestId || "")
  });
  const raw = res && res.body ? (res.base64Encoded ? "(binary-base64)" : res.body) : "";
  const text = maskSecrets(raw).slice(0, responseBodyLimit);
  return {
    ok: true,
    requestId: String(requestId || ""),
    truncated: raw.length > responseBodyLimit,
    body: text
  };
}

if (typeof chrome !== "undefined" && chrome.debugger) {
  chrome.debugger.onEvent.addListener((source, method, params) => {
    const navigatedPage = method === "Page.frameNavigated" && !(params && params.frame && params.frame.parentId);
    if (navigatedPage) navigationsByTab.set(source.tabId, pageMark(source.tabId) + 1);
    const session = cdpSessions.get(source.tabId);
    if (!session) return;
    if (method === "Page.javascriptDialogOpening") {
      const type = String((params && params.type) || "alert");
      const policy = dialogPolicyByTab.get(source.tabId);
      const accept = type === "alert" || type === "beforeunload" || Boolean(policy);
      pushCapped(session.dialogs, {
        type,
        message: String((params && params.message) || "").slice(0, 500),
        handled: accept ? "accepted" : "dismissed",
        at: Date.now()
      }, 20);
      sendCdp(source.tabId, "Page.handleJavaScriptDialog", { accept, promptText: policy ? policy.promptText : "" }).catch(() => {});
      return;
    }
    if (method === "Page.screencastFrame") {
      sendCdp(source.tabId, "Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
      if (session.onFrame) session.onFrame(params);
      return;
    }
    if (method === "Runtime.consoleAPICalled") {
      const type = String((params && params.type) || "log");
      const text = ((params && params.args) || []).map(cdpArgText).join(" ");
      recordConsole(session, {
        type: type === "warning" ? "warn" : type,
        text: maskSecrets(text).slice(0, 1200),
        at: new Date().toISOString()
      }, type === "error" || type === "warning" || type === "assert");
      return;
    }
    if (method === "Runtime.exceptionThrown") {
      const exceptionInfo = (params && params.exceptionDetails) || {};
      const text = (exceptionInfo.exception && exceptionInfo.exception.description) || exceptionInfo.text || "Page exception";
      recordConsole(session, {
        type: "exception",
        text: maskSecrets(String(text)).slice(0, 1200),
        at: new Date().toISOString()
      }, true);
      return;
    }
    if (method === "Log.entryAdded") {
      const entry = (params && params.entry) || {};
      const severe = entry.level === "error" || entry.level === "warning";
      recordConsole(session, {
        type: entry.level === "warning" ? "warn" : (severe ? "error" : String(entry.level || "info")),
        text: maskSecrets(String(entry.text || "")).slice(0, 1200),
        url: maskSecrets(entry.url),
        at: new Date().toISOString()
      }, severe);
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const req = (params && params.request) || {};
      const requestId = String((params && params.requestId) || "");
      const type = String((params && params.type) || "");
      if (!blockingResourceTypes.has(type)) return;
      const redirectedItem = params.redirectResponse ? session.networkById.get(requestId) : null;
      if (redirectedItem) {
        redirectedItem.status = Number(params.redirectResponse.status) || 0;
        redirectedItem.ok = true;
      }
      session.inFlight.set(requestId, String(params.loaderId || ""));
      session.lastNetworkActivity = Date.now();
      if (type !== "XHR" && type !== "Fetch" && type !== "Document") return;
      const item = {
        requestId,
        type: type.toLowerCase(),
        method: String(req.method || "GET").toUpperCase(),
        url: maskSecrets(req.url),
        status: null,
        ok: null,
        at: new Date().toISOString()
      };
      session.networkById.set(requestId, item);
      if (session.network.length >= cdpEventLimit) {
        const oldest = session.network[0];
        if (session.networkById.get(oldest.requestId) === oldest) session.networkById.delete(oldest.requestId);
      }
      pushCapped(session.network, item);
      return;
    }
    if (navigatedPage) {
      // Pedidos da página anterior podem nunca avisar que terminaram e prenderiam a espera de rede.
      for (const [requestId, loaderId] of Array.from(session.inFlight)) {
        if (loaderId !== params.frame.loaderId) session.inFlight.delete(requestId);
      }
      return;
    }
    if (method === "Network.responseReceived") {
      const requestId = String((params && params.requestId) || "");
      const res = (params && params.response) || {};
      const item = session.networkById.get(requestId);
      if (!item) return;
      item.status = Number(res.status) || 0;
      item.ok = item.status >= 200 && item.status < 400;
      item.mimeType = res.mimeType || "";
      session.lastNetworkActivity = Date.now();
      return;
    }
    if (method === "Network.loadingFinished") {
      const requestId = String((params && params.requestId) || "");
      if (session.inFlight.delete(requestId)) {
        session.lastNetworkActivity = Date.now();
      }
      return;
    }
    if (method === "Network.loadingFailed") {
      const requestId = String((params && params.requestId) || "");
      session.inFlight.delete(requestId);
      session.lastNetworkActivity = Date.now();
      const item = session.networkById.get(requestId);
      if (!item) return;
      item.ok = false;
      item.error = String((params && params.errorText) || "network-failed");
    }
  });

  chrome.debugger.onDetach.addListener((source) => {
    cdpSessions.delete(source.tabId);
    notifyCdpChange();
  });
}

if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    cdpSessions.delete(tabId);
    dialogPolicyByTab.delete(tabId);
    navigationsByTab.delete(tabId);
    notifyCdpChange();
  });
}
