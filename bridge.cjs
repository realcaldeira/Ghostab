const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const extensionId = "lbjkclgakgljpfekelbhigghaocpbhae";
const bridgeOrigin = "http://127.0.0.1:3939";
const extensionOrigin = "chrome-extension://" + extensionId;
const smallBodyLimit = 65536;
const largeBodyLimit = 25 * 1024 * 1024;
const longPollMs = 20000;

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
const secretFileName = /^\.env|\.(pem|key|pfx|p12|kdbx)$|^id_(rsa|ed25519)|(^|[._-])(creds?|credentials?|secrets?|tokens?)([._-]|$)/i;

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
let nextCommandId = 1;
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
    const parts = [];
    let size = 0;
    request.on("data", (part) => {
      size += part.length;
      if (size > limit) {
        reject(new Error("too-large"));
        request.destroy();
        return;
      }
      parts.push(part);
    });
    request.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    request.on("error", reject);
  });
}

function isExtensionConnected() {
  if (waitingPollers.length > 0) return true;
  return lastExtensionContact > 0 && Date.now() - lastExtensionContact < 25000;
}

function dispatchQueue() {
  while (commandQueue.length > 0 && waitingPollers.length > 0) {
    const poller = waitingPollers.shift();
    clearTimeout(poller.timer);
    const item = commandQueue.shift();
    sendJson(poller.response, 200, item, poller.cors);
  }
}

function realPathOrNull(target) {
  try {
    return fs.realpathSync.native(target);
  } catch (error) {
    return null;
  }
}

function resolveWithExistingAncestor(target) {
  const resolved = path.resolve(String(target || ""));
  const direct = realPathOrNull(resolved);
  if (direct) return direct;
  const tail = [];
  let current = resolved;
  while (true) {
    const parent = path.dirname(current);
    tail.unshift(path.basename(current));
    if (parent === current) return resolved;
    const realParent = realPathOrNull(parent);
    if (realParent) return path.join(realParent, ...tail);
    current = parent;
  }
}

function isInsideDir(base, candidate) {
  const realBase = realPathOrNull(base) || path.resolve(base);
  const rel = path.relative(realBase, candidate);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function allowedImagePath(destination, dirs = allowedImageDirs) {
  const resolvedPath = resolveWithExistingAncestor(destination);
  if (!/\.(png|jpe?g|gif)$/i.test(resolvedPath)) return null;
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

function saveImageFromOutput(output, destination) {
  if (!destination || !output || !output.imageBase64) return output;
  try {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const buffer = Buffer.from(output.imageBase64, "base64");
    fs.writeFileSync(destination, buffer);
    const { imageBase64, ...rest } = output;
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
  readBody(request, smallBodyLimit).then((text) => {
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
  if (commandQueue.length > 0) {
    const item = commandQueue.shift();
    sendJson(response, 200, item, cors);
    return;
  }
  const entry = { response, cors, timer: null };
  entry.timer = setTimeout(() => {
    const idx = waitingPollers.indexOf(entry);
    if (idx >= 0) waitingPollers.splice(idx, 1);
    lastExtensionContact = Date.now();
    sendJson(response, 200, { noop: true }, cors);
  }, longPollMs);
  request.on("close", () => {
    const idx = waitingPollers.indexOf(entry);
    if (idx >= 0) waitingPollers.splice(idx, 1);
    clearTimeout(entry.timer);
  });
  waitingPollers.push(entry);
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
  readBody(request, largeBodyLimit).then((text) => {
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
      pendingCommands.delete(id);
      clearTimeout(pending.timer);
      let output = saveImageFromOutput(data.response, pending.imagePath);
      if (output && Array.isArray(output.results)) {
        output = {
          ...output,
          results: output.results.map((item, index) => saveImageFromOutput(item, pending.stepImagePaths[index]))
        };
      }
      sendJson(pending.response, 200, output || { error: "no-response" });
    }
    sendJson(response, 200, { ok: true }, cors);
  }).catch(() => refuse(response, 400, "reply-body"));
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
  readBody(request, smallBodyLimit).then((text) => {
    let command;
    try {
      command = JSON.parse(text);
    } catch (error) {
      refuse(response, 400);
      return;
    }
    if (!command || typeof command.action !== "string" || !command.action) {
      sendJson(response, 400, { error: "action-required" });
      return;
    }
    const isBatch = command.action === "batch";
    const steps = isBatch && Array.isArray(command.steps) ? command.steps : [];
    const preps = [command, ...steps].map((item) => (
      item && typeof item === "object" ? prepareCommandFiles(item) : { error: "invalid-step" }
    ));
    const rejected = preps.find((prep) => prep.error);
    if (rejected) {
      sendJson(response, 400, { error: rejected.error });
      return;
    }
    const imagePath = preps[0].imagePath;
    const stepImagePaths = preps.slice(1).map((prep) => prep.imagePath);
    const maxTimeoutMs = isBatch ? 300000 : 60000;
    const defaultTimeoutMs = isBatch ? 120000 : (command.action === "record-stop" ? 60000 : 25000);
    const timeoutMs = Math.min(maxTimeoutMs, Math.max(2000, Number(command.timeoutMs) || defaultTimeoutMs));
    const id = nextCommandId++;
    const timer = setTimeout(() => {
      pendingCommands.delete(id);
      const idx = commandQueue.findIndex((item) => item.id === id);
      if (idx >= 0) commandQueue.splice(idx, 1);
      sendJson(response, 504, {
        error: isExtensionConnected() ? "timed-out" : "extension-disconnected"
      });
    }, timeoutMs);
    pendingCommands.set(id, { response, timer, imagePath, stepImagePaths });
    commandQueue.push({ id, command });
    dispatchQueue();
  }).catch(() => refuse(response, 400));
}

const server = http.createServer((request, response) => {
  const hostHeader = request.headers.host || "";
  if (hostHeader !== "127.0.0.1:3939") {
    refuse(response, 403);
    return;
  }
  const routePath = (request.url || "/").split("?")[0];
  if (request.method === "OPTIONS" && (routePath === "/poll" || routePath === "/reply")) {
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
  if (routePath === "/command") {
    if (request.method !== "POST") {
      refuse(response, 405);
      return;
    }
    handleCommand(request, response);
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
  server
};
