const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const extensionId = "lbjkclgakgljpfekelbhigghaocpbhae";
const bridgeOrigin = "http://127.0.0.1:3939";
const extensionOrigin = "chrome-extension://" + extensionId;
const resultBodyLimit = 65536;
const commandBodyLimit = 2 * 1024 * 1024;
const largeBodyLimit = 25 * 1024 * 1024;
const longPollMs = 20000;
const bridgeVersion = require("./package.json").version;

function parseExtraDirs(rawValue, platform = process.platform) {
  const separator = platform === "win32" ? ";" : /[:;]/;
  return String(rawValue || "")
    .split(separator)
    .map((dir) => dir.trim())
    .filter(Boolean);
}

function buildAllowedImageDirs(extraDirs, platform = process.platform) {
  const dirs = [path.resolve(os.tmpdir())];
  if (platform !== "win32") {
    dirs.push("/tmp");
  }
  for (const dir of extraDirs) {
    dirs.push(path.resolve(dir));
  }
  return Array.from(new Set(dirs));
}

const extraAllowedDirs = parseExtraDirs(process.env.GHOSTAB_DIRS);
const allowedImageDirs = buildAllowedImageDirs(extraAllowedDirs);
const allowedUploadDirs = [
  ...allowedImageDirs,
  path.resolve(os.homedir(), "Downloads")
];
const bridgePageActions = new Set(["ping", "reload"]);
const extensionRoutes = new Set(["/poll", "/reply", "/pending"]);
const secretFileName = /^\.env|\.(env|pem|key|pfx|p12|p8|ppk|jks|keystore|kdbx)$|^id_(rsa|dsa|ecdsa|ed25519)|(^|[\s._-])(creds?|credentials?|secrets?|tokens?|passwords?|senhas?)([\s._-]|$)/i;

const bridgePageHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>bridge</title></head>
<body>
<pre id="result">waiting</pre>
<iframe id="panel" hidden></iframe>
<script>
const params = new URLSearchParams(location.search);
const request = {
  action: params.get("action") || "ping",
  url: params.get("url") || "",
  groupName: params.get("group") || "Ghostab",
  tabId: Number(params.get("tab") || ""),
  windowId: Number(params.get("window") || "")
};
const extensionId = ${JSON.stringify(extensionId)};
const panelOrigin = "chrome-extension://" + extensionId;
const panel = document.getElementById("panel");
let settled = false;
let panelLoaded = false;
function closeBridgePage() {
  try {
    panel.contentWindow.postMessage({ action: "close-bridge" }, panelOrigin);
  } catch (error) {}
}
function publish(value) {
  if (settled) return;
  settled = true;
  clearTimeout(fallbackTimer);
  clearTimeout(deadlineTimer);
  document.getElementById("result").textContent = JSON.stringify(value);
  fetch("/result", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value)
  }).then((response) => {
    if (response.ok && panelLoaded) closeBridgePage();
  }).catch(() => {});
}
function sendThroughBackground() {
  if (settled || panelLoaded) return;
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
    publish({ error: "extension-missing" });
    return;
  }
  chrome.runtime.sendMessage(extensionId, request, (reply) => {
    const failure = chrome.runtime.lastError;
    if (failure) {
      publish({ error: failure.message });
      return;
    }
    publish(reply || { error: "no-response" });
  });
}
window.addEventListener("message", (event) => {
  if (event.origin !== panelOrigin) return;
  publish(event.data || { error: "no-response" });
});
panel.addEventListener("load", () => {
  panelLoaded = true;
  clearTimeout(fallbackTimer);
  panel.contentWindow.postMessage(request, panelOrigin);
});
panel.src = panelOrigin + "/panel.html";
const fallbackTimer = setTimeout(sendThroughBackground, 1500);
const deadlineTimer = setTimeout(() => publish({ error: "timed-out" }), 15000);
</script>
</body>
</html>`;

let latest = { sequence: 0, body: null };
// Começa pelo relógio para não repetir ids: depois de reiniciar, uma resposta atrasada cairia em outro comando.
let nextCommandId = Date.now();
let lastExtensionContact = 0;
let lastRefusal = null;
const commandQueue = [];
const pendingCommands = new Map();
const waitingPollers = [];

function extensionCorsHeaders(request) {
  if ((request.headers.origin || "") !== extensionOrigin) return {};
  return {
    "access-control-allow-origin": extensionOrigin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-allow-private-network": "true"
  };
}

function sendJson(response, code, body, extras) {
  if (response.headersSent || response.writableEnded) return;
  response.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extras || {})
  });
  response.end(JSON.stringify(body));
}

function refuse(response, code, reason) {
  if (reason) {
    lastRefusal = { code, reason, at: new Date().toISOString() };
  }
  if (response.headersSent || response.writableEnded) return;
  response.writeHead(code);
  response.end();
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    let parts = [];
    let size = 0;
    request.on("data", (part) => {
      size += part.length;
      if (size > limit) parts = [];
      else parts.push(part);
    });
    request.on("end", () => {
      // Recusar antes do fim do corpo fecharia a conexão com o cliente ainda escrevendo, e ele não leria a resposta.
      if (size > limit) reject(new Error("body-too-large"));
      else resolve(Buffer.concat(parts).toString("utf8"));
    });
    request.on("error", reject);
  });
}

function isExtensionConnected() {
  if (waitingPollers.length > 0) return true;
  return lastExtensionContact > 0 && Date.now() - lastExtensionContact < 25000;
}

function dispatchQueue() {
  while (commandQueue.length > 0 && waitingPollers.length > 0) {
    const poller = waitingPollers[0];
    const { response } = poller;
    if (response.destroyed || response.writableEnded) {
      poller.remove();
      continue;
    }
    const item = takeQueuedCommand();
    if (poller.stream) {
      const writable = response.write(JSON.stringify(item) + "\n");
      if (writable && item.command.action !== "reload") continue;
      response.end();
    } else {
      sendJson(response, 200, item, poller.cors);
    }
    poller.remove();
  }
}

function takeQueuedCommand() {
  const { id, command, deadline } = commandQueue.shift();
  return { id, command, limitMs: Math.max(0, deadline - Date.now()) };
}

function forgetCommand(id) {
  const pending = pendingCommands.get(id);
  if (pending) clearTimeout(pending.timer);
  pendingCommands.delete(id);
  const idx = commandQueue.findIndex((item) => item.id === id);
  if (idx >= 0) commandQueue.splice(idx, 1);
}

function realPathOrNull(target) {
  try {
    return fs.realpathSync.native(target);
  } catch (error) {
    return null;
  }
}

function isSymbolicLink(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch (error) {
    return false;
  }
}

// null quando o caminho passa por um link quebrado: gravar nele criaria o arquivo do outro lado, fora do que foi conferido.
function resolveWithExistingAncestor(target) {
  const resolved = path.resolve(String(target || ""));
  const direct = realPathOrNull(resolved);
  if (direct) return direct;
  const tail = [];
  let current = resolved;
  while (true) {
    if (isSymbolicLink(current)) return null;
    const parent = path.dirname(current);
    tail.unshift(path.basename(current));
    if (parent === current) return resolved;
    const realParent = realPathOrNull(parent);
    if (realParent) return path.join(realParent, ...tail);
    current = parent;
  }
}

function isInsideDir(base, candidate) {
  const realBase = resolveWithExistingAncestor(base);
  if (!realBase) return false;
  const rel = path.relative(realBase, candidate);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function allowedImagePath(destination, dirs = allowedImageDirs) {
  const resolvedPath = resolveWithExistingAncestor(destination);
  if (!resolvedPath || !/\.(png|jpe?g|gif)$/i.test(resolvedPath)) return null;
  const ok = dirs.some((base) => isInsideDir(base, resolvedPath));
  return ok ? resolvedPath : null;
}

function validateUploadFiles(matchList, dirs = allowedUploadDirs) {
  const entries = Array.isArray(matchList) ? matchList : (matchList ? [matchList] : []);
  if (!entries.length) return null;
  const validated = [];
  for (const item of entries) {
    const realFile = realPathOrNull(path.resolve(String(item || "")));
    if (!realFile || !fs.statSync(realFile).isFile()) return null;
    const ok = dirs.some((base) => {
      const realBase = realPathOrNull(base);
      if (!realBase) return false;
      const rel = path.relative(realBase, realFile);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
      return !rel.split(path.sep).some((segment) => segment.startsWith("."));
    });
    if (!ok || secretFileName.test(path.basename(realFile))) return null;
    validated.push(realFile);
  }
  return validated;
}

// Um action que não fosse texto passaria pelas travas de arquivo abaixo e a extensão ainda o entenderia.
function hasAction(command) {
  return Boolean(command) && typeof command.action === "string" && command.action !== "";
}

// Quanto a ponte espera pela extensão antes de desistir do comando.
function commandTimeoutMs({ action, timeoutMs }) {
  const isBatch = action === "batch";
  const longestMs = isBatch ? 300000 : 60000;
  const usualMs = isBatch ? 120000 : (action === "record-stop" ? 60000 : 25000);
  return Math.min(longestMs, Math.max(2000, Number(timeoutMs) || usualMs));
}

function prepareCommandFiles(command) {
  let imagePath = null;
  if ((command.action === "screenshot" || command.action === "record-stop") && command.file) {
    imagePath = allowedImagePath(command.file);
    if (!imagePath) return { error: "image-path-not-allowed" };
  }
  if (command.action === "upload") {
    const files = validateUploadFiles(command.files || command.file);
    if (!files) return { error: "upload-file-invalid-or-not-allowed" };
    command.files = files;
    delete command.file;
  }
  return { imagePath };
}

function saveImageFromOutput(output, destination, compacted) {
  if (!destination || !output || !output.imageBase64) return output;
  try {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const buffer = compacted || Buffer.from(output.imageBase64, "base64");
    fs.writeFileSync(destination, buffer);
    const { imageBase64, compactPng, ...rest } = output;
    return { ...rest, file: destination, bytes: buffer.length };
  } catch (error) {
    return { error: "failed-to-write-image: " + error.message };
  }
}

function storeResult(request, response) {
  const origin = request.headers.origin || "";
  const type = request.headers["content-type"] || "";
  if (origin !== bridgeOrigin || !type.startsWith("application/json")) {
    refuse(response, 403);
    return;
  }
  readBody(request, resultBodyLimit).then((text) => {
    let body;
    try {
      body = JSON.parse(text);
    } catch (error) {
      refuse(response, 400);
      return;
    }
    latest = { sequence: latest.sequence + 1, body };
    sendJson(response, 200, latest);
  }).catch(() => refuse(response, 400));
}

function handlePoll(request, response) {
  const origin = request.headers.origin || "";
  if (origin !== extensionOrigin) {
    refuse(response, 403, "poll-origin:" + origin);
    return;
  }
  const cors = extensionCorsHeaders(request);
  lastExtensionContact = Date.now();
  // Com um reload à espera, a extensão pede respostas curtas para ver logo quando pode recarregar.
  const params = new URL(request.url, bridgeOrigin).searchParams;
  const wantedMs = Number(params.get("wait"));
  const stream = params.get("stream") === "1";
  if (stream) {
    response.writeHead(200, {
      ...cors,
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    });
    response.flushHeaders();
  }
  const entry = {
    response, cors, stream,
    remove() {
      const idx = waitingPollers.indexOf(entry);
      if (idx >= 0) waitingPollers.splice(idx, 1);
      clearTimeout(entry.timer);
    }
  };
  entry.timer = setTimeout(() => {
    entry.remove();
    lastExtensionContact = Date.now();
    if (stream) response.end();
    else sendJson(response, 200, { noop: true }, cors);
  }, wantedMs > 0 ? Math.min(wantedMs, longPollMs) : longPollMs);
  response.once("close", entry.remove);
  waitingPollers.push(entry);
  dispatchQueue();
}

function handleExtensionReply(request, response) {
  const origin = request.headers.origin || "";
  const type = request.headers["content-type"] || "";
  if (origin !== extensionOrigin || !type.startsWith("application/json")) {
    refuse(response, 403, "reply-origin:" + origin);
    return;
  }
  const cors = extensionCorsHeaders(request);
  lastExtensionContact = Date.now();
  readBody(request, largeBodyLimit).then(async (text) => {
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      refuse(response, 400, "reply-json");
      return;
    }
    const id = Number(data && data.id);
    const pending = pendingCommands.get(id);
    if (pending) {
      let compacted;
      if (pending.imagePath && data.response?.compactPng && typeof data.response.imageBase64 === "string") {
        const { compactPng } = require("./png.cjs");
        compacted = await compactPng(Buffer.from(data.response.imageBase64, "base64"));
        if (!pendingCommands.has(id)) return sendJson(response, 200, { ok: true }, cors);
      }
      forgetCommand(id);
      let output = saveImageFromOutput(data.response, pending.imagePath, compacted);
      if (output && Array.isArray(output.results)) {
        output = {
          ...output,
          results: output.results.map((item, index) => saveImageFromOutput(item, pending.stepImagePaths[index]))
        };
      }
      sendJson(pending.response, 200, output || { error: "no-response" });
    }
    sendJson(response, 200, { ok: true }, cors);
  }).catch((error) => refuse(response, error.message === "body-too-large" ? 413 : 400, "reply-body:" + error.message));
}

function handleCommand(request, response) {
  if (request.headers.origin) {
    refuse(response, 403);
    return;
  }
  const type = request.headers["content-type"] || "";
  if (!type.startsWith("application/json")) {
    refuse(response, 415);
    return;
  }
  readBody(request, commandBodyLimit).then((text) => {
    let command;
    try {
      command = JSON.parse(text);
    } catch (error) {
      refuse(response, 400);
      return;
    }
    if (!hasAction(command)) {
      sendJson(response, 400, { error: "action-required" });
      return;
    }
    const steps = command.action === "batch" && Array.isArray(command.steps) ? command.steps : [];
    const preps = [command, ...steps].map((item) => (hasAction(item) ? prepareCommandFiles(item) : { error: "invalid-step" }));
    const refused = preps.findIndex((prep) => prep.error);
    if (refused >= 0) {
      sendJson(response, 400, { error: preps[refused].error, ...(refused ? { step: refused } : {}) });
      return;
    }
    const imagePath = preps[0].imagePath;
    const stepImagePaths = preps.slice(1).map((prep) => prep.imagePath);
    const timeoutMs = commandTimeoutMs(command);
    const id = nextCommandId++;
    const timer = setTimeout(() => {
      forgetCommand(id);
      sendJson(response, 504, {
        error: isExtensionConnected() ? "timed-out" : "extension-disconnected"
      });
    }, timeoutMs);
    pendingCommands.set(id, { response, timer, imagePath, stepImagePaths });
    commandQueue.push({ id, command, deadline: Date.now() + timeoutMs });
    response.on("close", () => forgetCommand(id));
    dispatchQueue();
  }).catch((error) => {
    if (error.message === "body-too-large") {
      sendJson(response, 413, { error: "body-too-large", maxBytes: commandBodyLimit });
      return;
    }
    refuse(response, 400);
  });
}

function handlePending(request, response) {
  const origin = request.headers.origin || "";
  if (origin !== extensionOrigin) {
    refuse(response, 403, "pending-origin:" + origin);
    return;
  }
  const id = Number(new URL(request.url, bridgeOrigin).searchParams.get("id"));
  sendJson(response, 200, { pending: pendingCommands.has(id) }, extensionCorsHeaders(request));
}

function handleShutdown(request, response) {
  const type = request.headers["content-type"] || "";
  if (request.headers.origin || !type.startsWith("application/json")) {
    refuse(response, 403);
    return;
  }
  request.resume();
  response.on("finish", () => {
    server.close();
    server.closeAllConnections?.();
    if (require.main === module) setTimeout(() => process.exit(0), 50);
  });
  sendJson(response, 200, { ok: true, stopped: true }, { connection: "close" });
}

const server = http.createServer((request, response) => {
  const hostHeader = request.headers.host || "";
  if (hostHeader !== "127.0.0.1:3939") {
    refuse(response, 403);
    return;
  }
  const routePath = (request.url || "/").split("?")[0];
  if (request.method === "OPTIONS" && extensionRoutes.has(routePath)) {
    if ((request.headers.origin || "") !== extensionOrigin) {
      refuse(response, 403, "options-origin");
      return;
    }
    response.writeHead(204, extensionCorsHeaders(request));
    response.end();
    return;
  }
  if (routePath === "/status") {
    sendJson(response, 200, {
      connected: isExtensionConnected(),
      version: bridgeVersion,
      pid: process.pid,
      lastContact: lastExtensionContact ? new Date(lastExtensionContact).toISOString() : null,
      waitingPollers: waitingPollers.length,
      pending: pendingCommands.size,
      lastRefusal
    });
    return;
  }
  if (routePath === "/poll") {
    if (request.method !== "POST") {
      refuse(response, 405);
      return;
    }
    handlePoll(request, response);
    return;
  }
  if (routePath === "/reply") {
    if (request.method !== "POST") {
      refuse(response, 405);
      return;
    }
    handleExtensionReply(request, response);
    return;
  }
  if (routePath === "/pending") {
    if (request.method !== "POST") {
      refuse(response, 405);
      return;
    }
    handlePending(request, response);
    return;
  }
  if (routePath === "/command") {
    if (request.method !== "POST") {
      refuse(response, 405);
      return;
    }
    handleCommand(request, response);
    return;
  }
  if (routePath === "/shutdown") {
    if (request.method !== "POST") {
      refuse(response, 405);
      return;
    }
    handleShutdown(request, response);
    return;
  }
  if (routePath === "/result") {
    if (request.method !== "POST") {
      refuse(response, 405);
      return;
    }
    storeResult(request, response);
    return;
  }
  if (routePath === "/latest") {
    sendJson(response, 200, latest);
    return;
  }
  if (routePath !== "/") {
    refuse(response, 404);
    return;
  }
  const fetchSite = request.headers["sec-fetch-site"] || "none";
  const pageAction = new URL(request.url || "/", bridgeOrigin).searchParams.get("action") || "ping";
  if (fetchSite !== "none" || !bridgePageActions.has(pageAction)) {
    refuse(response, 403, "page-action:" + pageAction);
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(bridgePageHtml);
});

server.on("error", (error) => {
  console.error(error.code === "EADDRINUSE" ? "a porta 3939 já está em uso" : error.message);
  process.exit(1);
});

if (require.main === module) {
  server.listen(3939, "127.0.0.1");
}

module.exports = {
  extensionId,
  parseExtraDirs,
  buildAllowedImageDirs,
  allowedImagePath,
  validateUploadFiles,
  prepareCommandFiles,
  commandTimeoutMs,
  server
};
