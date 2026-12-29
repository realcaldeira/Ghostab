#!/usr/bin/env node
const fs = require("fs");
const http = require("http");
const path = require("path");
const { commandTimeoutMs } = require("./bridge.cjs");

const bridgeHost = "127.0.0.1";
const bridgePort = 3939;
const defaultGroupName = "Ghostab";
const startWaitMs = 45000;
const answerLimitMs = 5000;
const projectVersion = require("./package.json").version;
const smallestTabIdGuess = 1000000;
const guidePath = path.join(__dirname, "CLI.md");

const legacyCommandNames = {
  abas: "tabs",
  listar: "groups",
  abrir: "open",
  navegar: "navigate",
  voltar: "back",
  avancar: "forward",
  ler: "read",
  texto: "text",
  arvore: "tree",
  localizar: "find",
  clicar: "click",
  arrastar: "drag",
  digitar: "type",
  preencher: "fill",
  formulario: "form-input",
  entrar: "login",
  tecla: "key",
  rolar: "scroll",
  esperar: "wait",
  "aguardar-rede": "wait-for-network",
  capturar: "screenshot",
  "capturar-inteira": "screenshot-full",
  rede: "network",
  "corpo-rede": "response-body",
  anexar: "attach",
  desanexar: "detach",
  "desanexar-todos": "detach-all",
  selecionar: "select",
  fechar: "close",
  lote: "batch",
  recarregar: "reload",
  iniciar: "start",
  parar: "stop",
  reiniciar: "restart",
  ajuda: "help",
  guia: "help",
  preferencias: "settings"
};

const legacyActionNames = {
  ...legacyCommandNames,
  listar: "groups",
  mostrar: "show"
};

const legacyFieldNames = {
  acao: "action",
  abaId: "tabId",
  janelaId: "windowId",
  nomeGrupo: "groupName",
  endereco: "url",
  aguardar: "waitForLoad",
  focar: "focus",
  texto: "text",
  seletor: "selector",
  indice: "index",
  valor: "value",
  opcao: "option",
  campo: "field",
  buscar: "search",
  manterAberto: "keepOpen",
  tecla: "key",
  repetir: "repeat",
  botao: "button",
  duplo: "doubleClick",
  triplo: "tripleClick",
  cliques: "clickCount",
  modificadores: "modifierKeys",
  humano: "humanLike",
  arquivo: "file",
  arquivos: "files",
  paginaInteira: "fullPage",
  atrasoMs: "delayMs",
  formato: "format",
  qualidade: "quality",
  escala: "scale",
  regiao: "region",
  nativa: "nativeResolution",
  filtro: "filter",
  limpar: "clear",
  padrao: "pattern",
  todos: "all",
  limite: "limit",
  codigo: "code",
  consulta: "query",
  profundidade: "depth",
  limiteCaracteres: "maxChars",
  limiteTexto: "maxText",
  direcao: "direction",
  quantidade: "amount",
  pontoX: "pointX",
  pontoY: "pointY",
  ociosoMs: "idleMs",
  passos: "steps",
  continuarNoErro: "continueOnError",
  esperarCursor: "waitForCursor",
  tentativas: "attempts",
  origem: "origin",
  destino: "destination",
  seletorOrigem: "sourceSelector",
  textoOrigem: "sourceText",
  seletorDestino: "targetSelector",
  textoDestino: "targetText"
};

const legacyValues = {
  direction: { baixo: "down", cima: "up", direita: "right", esquerda: "left" },
  button: { direito: "right", esquerdo: "left" },
  filter: { interativo: "interactive" }
};

const legacyWords = {
  duplo: "double",
  triplo: "triple",
  direito: "right",
  humano: "human",
  buscar: "search",
  interativo: "interactive",
  baixo: "down",
  cima: "up",
  direita: "right",
  esquerda: "left"
};

function normalizeLegacyPayload(payload) {
  if (Array.isArray(payload)) return payload.map(normalizeLegacyPayload);
  if (!payload || typeof payload !== "object") return payload;
  const normalized = {};
  for (const [field, value] of Object.entries(payload)) {
    const englishField = legacyFieldNames[field] || field;
    let englishValue = normalizeLegacyPayload(value);
    if (englishField === "action" && typeof value === "string") englishValue = legacyActionNames[value] || value;
    if (legacyValues[englishField] && typeof value === "string") englishValue = legacyValues[englishField][value] || value;
    normalized[englishField] = englishValue;
  }
  return normalized;
}

const bridgeFixes = {
  "extension-disconnected": "A ponte está no ar, mas a extensão não respondeu. Confira se o Chrome está aberto e se a extensão Ghostab está ativa em chrome://extensions (pasta " + __dirname + ").",
  "bridge-not-started": "Não foi possível subir a ponte na porta " + bridgePort + ". Veja se outra aplicação usa essa porta.",
  "bridge-unreachable": "O sistema não deixou este processo falar com a porta " + bridgePort + " desta máquina. Num sandbox, como o do Claude Code, rode fora dele ou ligue sandbox.network.allowLocalBinding.",
  "bridge-not-responding": "A ponte aceitou a conexão e não respondeu. Encerre o processo node bridge.cjs (porta " + bridgePort + ") e rode: node cli.cjs start",
  "port-in-use": "Quem responde na porta " + bridgePort + " é outra aplicação, não a ponte do Ghostab. Encerre-a e rode: node cli.cjs start"
};

function bridgeError(code, message) {
  return Object.assign(new Error(code), { code, details: { error: code, ...(message ? { message } : {}), fix: bridgeFixes[code] } });
}

// Com estes erros a ponte nem recebeu o pedido. Sem ninguém na porta a conexão é recusada; qualquer outra falha ao conectar
// não diz se há ponte.
const undeliveredErrors = new Set(["ECONNREFUSED", "bridge-unreachable", "port-in-use"]);

function explainFailure(error) {
  return error.syscall === "connect" && error.code !== "ECONNREFUSED" ? bridgeError("bridge-unreachable", error.message) : error;
}

// A ponte responde na hora, menos a um comando, que pode levar o tempo que ela dá à extensão.
function sendRequest(method, route, body, agent) {
  const timeout = answerLimitMs + (route === "/command" ? commandTimeoutMs(body) : 0);
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body), "utf8") : null;
    const headers = { host: bridgeHost + ":" + bridgePort };
    if (payload) {
      headers["content-type"] = "application/json; charset=utf-8";
      headers["content-length"] = String(payload.length);
    }
    const request = http.request({ host: bridgeHost, port: bridgePort, method, path: route, headers, timeout, agent }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve({ status: response.statusCode, body: text ? JSON.parse(text) : null });
        } catch (error) {
          reject(bridgeError("port-in-use"));
        }
      });
      response.on("error", reject);
    });
    request.on("error", (error) => reject(explainFailure(error)));
    request.on("timeout", () => request.destroy(bridgeError("bridge-not-responding")));
    if (payload) request.write(payload);
    request.end();
  });
}

function normalizeGroupName(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return undefined;
  if (trimmed === defaultGroupName || trimmed.startsWith(defaultGroupName + " ")) return trimmed.slice(0, 40);
  return (defaultGroupName + " · " + trimmed).slice(0, 40);
}

function parseFlags(args) {
  const positional = [];
  let groupName = normalizeGroupName(process.env.GHOSTAB_GROUP);
  let focus = false;
  let anyTab = false;
  let tabId;
  for (let i = 0; i < args.length; i += 1) {
    const argument = args[i];
    if (argument === "--group" || argument === "--grupo") {
      if (args[i + 1] && !args[i + 1].startsWith("--")) {
        groupName = normalizeGroupName(args[i + 1]);
        i += 1;
      }
      continue;
    }
    const inlineGroup = argument.match(/^--(?:group|grupo)=(.*)$/);
    if (inlineGroup) {
      groupName = normalizeGroupName(inlineGroup[1]);
      continue;
    }
    if (argument === "--tab" || argument === "--aba") {
      tabId = tabIdFrom(args[i + 1] || "?");
      i += 1;
      continue;
    }
    const inlineTab = argument.match(/^--(?:tab|aba)=(.*)$/);
    if (inlineTab) {
      tabId = tabIdFrom(inlineTab[1] || "?");
      continue;
    }
    if (argument === "--focus" || argument === "--focar") {
      focus = true;
      continue;
    }
    if (argument === "--any-tab") {
      anyTab = true;
      continue;
    }
    positional.push(argument);
  }
  return { positional, groupName, focus, anyTab, tabId };
}

function isRef(value) {
  return /^ref_\d+$/.test(String(value || ""));
}

function word(value) {
  const text = String(value || "");
  return legacyWords[text] || text;
}

function usageError(code, details) {
  return Object.assign(new Error(code), { details: { error: code, ...details } });
}

function tabIdFrom(value) {
  if (value === undefined || value === "") return undefined;
  const tabId = Number(value);
  if (!Number.isInteger(tabId) || tabId <= 0) {
    throw usageError("invalid-tab-id", { value: String(value), hint: "use o tabId numérico devolvido por open ou tabs" });
  }
  return tabId;
}

function numberFrom(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw usageError("invalid-number", { field: name, value: String(value) });
  return number;
}

// "scroll down <tabId>", sem a quantidade: os tabIds do Chrome passam de um milhão, e ninguém pede uma rolagem desse tamanho.
function skipsScrollAmount(rest) {
  return rest.length === 2 && Number(rest[1]) >= smallestTabIdGuess;
}

function scrollArguments(rest) {
  const [amount, tabId] = skipsScrollAmount(rest) ? [undefined, rest[1]] : [rest[1], rest[2]];
  return {
    direction: word(rest[0] || "down"),
    amount: amount ? numberFrom(amount, "amount") : 3,
    tabId: tabIdFrom(tabId)
  };
}

function targetFromArgument(value) {
  const text = String(value || "");
  if (isRef(text)) return { ref: text };
  const point = text.match(/^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/);
  if (point) return { x: Number(point[1]), y: Number(point[2]) };
  return { text };
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^﻿/, ""));
}

function readCode(value) {
  const code = String(value || "");
  return code.startsWith("@") ? fs.readFileSync(code.slice(1), "utf8").replace(/^﻿/, "") : code;
}

const settingKeys = {
  cursor: "showCursor",
  notice: "showNotice",
  labels: "showLabels",
  "idle-detach": "detachWhenIdle",
  color: "accentColor",
  "notice-text": "noticeText",
  "protected-hosts": "protectedHosts",
  "auto-login-hosts": "autoLoginHosts",
  shortcuts: "shortcuts"
};
const switchKeys = new Set(["showCursor", "showNotice", "showLabels", "detachWhenIdle"]);
const switchWords = {
  on: true, true: true, 1: true, sim: true, ligar: true, ligado: true,
  off: false, false: false, 0: false, "não": false, nao: false, desligar: false, desligado: false
};

// Sem valor, recusa: gravar vazio apagaria, sem aviso, a lista de sites protegidos.
function settingArguments([name, ...words]) {
  if (!name) return {};
  const key = settingKeys[name] || name;
  if (key === "reset") return { key };
  const isSwitch = switchKeys.has(key);
  const listHint = key === "protectedHosts" ? "passe os sites a acrescentar" : "passe o novo valor, ou --clear para esvaziar";
  const hint = isSwitch ? "use on ou off" : listHint;
  if (!words.length) throw usageError("value-required", { field: name, hint });
  const value = words[0] === "--clear" ? "" : words.join(" ");
  if (!isSwitch) return { key, value };
  const position = value.toLowerCase();
  if (!Object.hasOwn(switchWords, position)) throw usageError("invalid-value", { field: name, value, hint });
  return { key, value: switchWords[position] };
}

// A ponte roda na pasta do projeto: um caminho relativo vale a partir de onde a CLI foi chamada.
function withAbsoluteFiles(body) {
  const absolute = (file) => (typeof file === "string" && file ? path.resolve(file) : file);
  if (body.file) body.file = absolute(body.file);
  if (body.files) body.files = Array.isArray(body.files) ? body.files.map(absolute) : absolute(body.files);
  if (Array.isArray(body.steps)) body.steps.filter(Boolean).forEach(withAbsoluteFiles);
  return body;
}

const commandBuilders = {
  ping: () => ({ action: "ping" }),
  tabs: () => ({ action: "tabs" }),
  groups: () => ({ action: "groups" }),
  open: (rest) => ({ action: "open", url: rest[0], tabId: tabIdFrom(rest[1]), waitForLoad: true }),
  navigate: (rest) => ({ action: "navigate", url: rest[0], tabId: tabIdFrom(rest[1]), waitForLoad: true }),
  back: (rest) => ({ action: "back", tabId: tabIdFrom(rest[0]) }),
  forward: (rest) => ({ action: "forward", tabId: tabIdFrom(rest[0]) }),
  front: (rest) => ({ action: "front", tabId: tabIdFrom(rest[0]) }),
  read: (rest) => ({ action: "read", tabId: tabIdFrom(rest[0]) }),
  text: (rest) => ({ action: "text", tabId: tabIdFrom(rest[0]) }),
  tree: (rest) => ({
    action: "tree",
    tabId: tabIdFrom(rest[0]),
    filter: rest[1] ? word(rest[1]) : undefined,
    ref: rest[2] || undefined
  }),
  find: (rest) => ({ action: "find", query: rest[0], tabId: tabIdFrom(rest[1]) }),
  toasts: (rest) => ({ action: "toasts", tabId: tabIdFrom(rest[0]) }),
  click: (rest) => {
    const variant = word(rest[2]);
    return {
      action: "click",
      ...targetFromArgument(rest[0]),
      tabId: tabIdFrom(rest[1]),
      doubleClick: variant === "double",
      tripleClick: variant === "triple",
      button: variant === "right" ? "right" : undefined
    };
  },
  hover: (rest) => ({ action: "hover", ...targetFromArgument(rest[0]), tabId: tabIdFrom(rest[1]) }),
  drag: (rest) => ({
    action: "drag",
    origin: targetFromArgument(rest[0]),
    destination: targetFromArgument(rest[1]),
    tabId: tabIdFrom(rest[2])
  }),
  type: (rest) => ({ action: "type", text: rest[0], tabId: tabIdFrom(rest[1]), humanLike: word(rest[2]) === "human" }),
  fill: (rest) => ({
    action: "fill",
    ...(isRef(rest[0]) ? { ref: rest[0] } : { placeholder: rest[0] }),
    value: rest[1],
    tabId: tabIdFrom(rest[2]),
    humanLike: word(rest[3]) === "human"
  }),
  "form-input": (rest) => ({ action: "form-input", ref: rest[0], value: rest[1], tabId: tabIdFrom(rest[2]) }),
  login: (rest) => ({ action: "login", tabId: tabIdFrom(rest[0]) }),
  key: (rest) => ({
    action: "key",
    key: rest[0] || "Enter",
    tabId: tabIdFrom(rest[1]),
    repeat: rest[2] ? numberFrom(rest[2], "repeat") : undefined
  }),
  upload: (rest) => ({
    action: "upload",
    file: rest[0],
    ...(isRef(rest[1]) ? { ref: rest[1] } : { selector: rest[1] || 'input[type="file"]' }),
    tabId: tabIdFrom(rest[2])
  }),
  scroll: (rest) => (isRef(rest[0])
    ? { action: "scroll", ref: rest[0], tabId: tabIdFrom(rest[1]) }
    : { action: "scroll", ...scrollArguments(rest) }),
  wait: (rest) => {
    const target = String(rest[0] || "");
    return { action: "wait", ...(/^\d+$/.test(target) ? { ms: Number(target) } : { text: target }), tabId: tabIdFrom(rest[1]) };
  },
  "wait-for-network": (rest) => ({ action: "wait-for-network", tabId: tabIdFrom(rest[0]), idleMs: rest[1] ? numberFrom(rest[1], "idleMs") : 500 }),
  screenshot: (rest) => ({ action: "screenshot", file: rest[0], tabId: tabIdFrom(rest[1]) }),
  "screenshot-full": (rest) => ({ action: "screenshot", file: rest[0], fullPage: true, tabId: tabIdFrom(rest[1]) }),
  zoom: (rest) => ({
    action: "screenshot",
    file: rest[0],
    region: String(rest[1] || "").split(",").map(Number),
    tabId: tabIdFrom(rest[2])
  }),
  console: (rest) => ({ action: "console", tabId: tabIdFrom(rest[0]), pattern: rest[1] || undefined }),
  network: (rest) => ({ action: "network", filter: rest[0] || "", tabId: tabIdFrom(rest[1]) }),
  "response-body": (rest) => ({ action: "response-body", requestId: rest[0], tabId: tabIdFrom(rest[1]) }),
  attach: (rest) => ({ action: "attach", tabId: tabIdFrom(rest[0]) }),
  detach: (rest) => ({ action: "detach", tabId: tabIdFrom(rest[0]) }),
  "detach-all": () => ({ action: "detach-all" }),
  select: (rest) => ({
    action: "select",
    field: rest[0],
    option: rest[1],
    tabId: tabIdFrom(rest[2]),
    search: word(rest[3]) === "search"
  }),
  close: (rest) => ({ action: "close", tabId: tabIdFrom(rest[0]) }),
  batch: (rest) => {
    const content = normalizeLegacyPayload(readJsonFile(rest[0]));
    const body = Array.isArray(content) ? { steps: content } : content;
    return { ...body, action: "batch", tabId: tabIdFrom(rest[1]) ?? body.tabId };
  },
  js: (rest) => ({ action: "js", code: readCode(rest[0]), tabId: tabIdFrom(rest[1]) }),
  settings: (rest) => ({ action: "settings", ...settingArguments(rest) }),
  "silent-debugger": (rest) => ({ localScript: "silent-debugger.cjs", mode: rest[0] || "status" }),
  "record-start": (rest) => ({ action: "record-start", tabId: tabIdFrom(rest[0]) }),
  "record-stop": (rest) => ({ action: "record-stop", file: rest[0], tabId: tabIdFrom(rest[1]) }),
  reload: () => ({ action: "reload" }),
  json: (rest) => normalizeLegacyPayload(String(rest[0] || "").startsWith("@")
    ? readJsonFile(String(rest[0]).slice(1))
    : JSON.parse(rest.join(" ")))
};

const commandsWithoutGroup = new Set(["ping", "groups", "detach-all", "close", "reload", "settings"]);

// Onde cada comando lê o tabId. O --tab entra nessa posição e os argumentos seguintes andam uma casa.
const tabIdPositions = {
  ...positionedAt(0, ["back", "forward", "front", "read", "text", "tree", "toasts", "login", "wait-for-network", "console", "attach", "detach", "close", "record-start"]),
  ...positionedAt(1, ["open", "navigate", "find", "click", "hover", "type", "key", "wait", "screenshot", "screenshot-full", "network", "response-body", "batch", "js", "record-stop"]),
  ...positionedAt(2, ["drag", "fill", "form-input", "upload", "zoom", "select"])
};

function positionedAt(position, commandNames) {
  return Object.fromEntries(commandNames.map((name) => [name, position]));
}

function scrollTabIdPosition(rest, tabId) {
  const isRepeated = skipsScrollAmount(rest) && Number(rest[1]) === tabId;
  return isRef(rest[0]) || isRepeated ? 1 : 2;
}

function insertTabId(commandName, rest, tabId) {
  const position = commandName === "scroll" ? scrollTabIdPosition(rest, tabId) : tabIdPositions[commandName];
  if (tabId === undefined || position === undefined) return rest;
  const before = Array.from({ length: position }, (_, index) => rest[index]);
  const after = rest.slice(Number(rest[position]) === tabId ? position + 1 : position);
  return [...before, String(tabId), ...after];
}

function buildRequest(args) {
  const { positional, groupName, focus, anyTab, tabId } = parseFlags(args);
  const [rawCommand, ...rest] = positional;
  const commandName = legacyCommandNames[rawCommand] || rawCommand;
  if (!commandName || commandName === "status") return { route: "/status", method: "GET" };
  const builder = commandBuilders[commandName];
  if (!builder) throw usageError("unknown-command", { command: commandName, hint: "rode: node cli.cjs help" });
  const body = withAbsoluteFiles(builder(insertTabId(commandName, rest, tabId)));
  if (tabId !== undefined && commandName === "json") body.tabId = tabId;
  if (!commandsWithoutGroup.has(commandName)) {
    if (groupName && !body.groupName) body.groupName = groupName;
    if (focus && body.focus === undefined) body.focus = true;
    if (anyTab) body.anyTab = true;
  }
  return { route: "/command", method: "POST", body };
}

function runLocalScript(scriptName, mode) {
  const { spawnSync } = require("child_process");
  const scriptPath = path.join(__dirname, scriptName);
  const run = scriptName.endsWith(".cjs")
    ? spawnSync(process.execPath, [scriptPath, mode], { stdio: "inherit" })
    : spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, mode], { stdio: "inherit" });
  process.exit(run.status === null ? 1 : run.status);
}

function startBridge() {
  const { spawn } = require("child_process");
  const bridge = spawn(process.execPath, [path.join(__dirname, "bridge.cjs")], {
    cwd: __dirname,
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  bridge.unref();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// null quando não há ninguém na porta; lança quando não dá para saber, ou quando quem atende trava ou não é a ponte.
async function readBridge(agent) {
  try {
    const { body } = await sendRequest("GET", "/status", undefined, agent);
    if (!body || typeof body.connected !== "boolean") throw bridgeError("port-in-use");
    return body;
  } catch (error) {
    if (error.code === "ECONNREFUSED") return null;
    throw error;
  }
}

// A ponte ainda conta como conectada por alguns segundos uma extensão que caiu; só o ping mostra que ela responde.
async function readExtensionVersion() {
  const { body } = await sendRequest("POST", "/command", { action: "ping", timeoutMs: answerLimitMs });
  return body && body.version;
}

async function ensureReady(waitMs) {
  const deadline = Date.now() + waitMs;
  let bridge = "running";
  let status = null;
  const notReady = (error) => ({ ready: false, bridge, error, fix: bridgeFixes[error] });
  while (Date.now() < deadline) {
    try {
      status = await readBridge();
      const version = status && status.connected ? await readExtensionVersion() : "";
      if (version) return { ready: true, bridge, status, version };
      if (!status && bridge === "running") {
        startBridge();
        bridge = "started";
      }
    } catch (error) {
      if (bridgeFixes[error.code]) return notReady(error.code);
    }
    await sleep(250);
  }
  return notReady(status ? "extension-disconnected" : "bridge-not-started");
}

async function runStop() {
  const notRunning = { status: 200, body: { ok: true, stopped: false, reason: "bridge-not-running" } };
  if (!(await readBridge())) return notRunning;
  const reply = await sendRequest("POST", "/shutdown", { stop: true }).catch(() => null);
  if (reply && reply.status === 200) return reply;
  // Outro stop pode ter chegado antes.
  if (!reply && !(await readBridge())) return notRunning;
  return {
    status: 502,
    body: { error: "bridge-outdated", hint: "a ponte no ar é de uma versão sem stop; encerre o processo node bridge.cjs (porta " + bridgePort + ") e rode start" }
  };
}

async function runRestart() {
  const stopped = await runStop();
  if (stopped.body.error) return stopped;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && await readBridge().catch(() => null)) await sleep(50);
  return startResult(await runStart());
}

function startResult(body) {
  return { status: body.ready ? 200 : 503, body };
}

async function runStart() {
  const readiness = await ensureReady(startWaitMs);
  if (!readiness.ready) return readiness;
  const { bridge, status, version } = readiness;
  const current = await sendRequest("POST", "/command", { action: "settings" });
  const updateSteps = [
    status.version !== projectVersion ? "restart" : "",
    version !== projectVersion ? "reload" : ""
  ].filter(Boolean);
  return {
    ready: true,
    bridge,
    version,
    ...(updateSteps.length ? { outdated: "código em disco é " + projectVersion + "; rode: " + updateSteps.map((step) => "node cli.cjs " + step).join(" e ") } : {}),
    settings: current.body && current.body.settings,
    guide: guidePath,
    nextStep: "Rode: node cli.cjs open <URL> --group \"<assunto>\""
  };
}

async function readStatus(agent) {
  const body = await readBridge(agent);
  return body ? { status: 200, body } : { status: 503, body: { error: "bridge-not-running", connected: false, hint: "rode: node cli.cjs start" } };
}

// Lança o que impediu a entrega. Depois de entregue, não dá para saber se o comando foi executado.
async function sendCommand({ method, route, body }, agent) {
  try {
    return await sendRequest(method, route, body, agent);
  } catch (error) {
    if (undeliveredErrors.has(error.code)) throw error;
    const problem = error.details || { error: "bridge-connection-lost", message: error.message };
    return { status: 502, body: { ...problem, hint: "o comando pode ter sido executado; confira a página antes de repetir" } };
  }
}

async function runCommand(request, agent) {
  try {
    return await sendCommand(request, agent);
  } catch (error) {
    if (error.code !== "ECONNREFUSED") throw error;
  }
  const readiness = await ensureReady(startWaitMs);
  return readiness.ready ? sendCommand(request, agent) : { status: 503, body: readiness };
}

function resultBody(result) {
  return result.body || (result.status >= 400 ? { error: "bridge-refused", status: result.status } : result.body);
}

function errorBody(error) {
  return error.details || { error: error.code || error.message, message: error.message };
}

function createSession() {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  let tail = Promise.resolve();
  let closed = false;
  async function execute(args) {
    if (!Array.isArray(args) || !args.length || !args.every((arg) => typeof arg === "string")) {
      return { error: "invalid-session-command" };
    }
    const request = buildRequest(args);
    if (request.body?.localScript) return { error: "unsupported-session-command" };
    return resultBody(request.route === "/status" ? await readStatus(agent) : await runCommand(request, agent));
  }
  return {
    run(args) {
      if (closed) return Promise.resolve({ error: "session-closed" });
      tail = tail.then(() => execute(args)).catch(errorBody);
      return tail;
    },
    async close() {
      closed = true;
      await tail;
      agent.destroy();
    }
  };
}

async function runSession() {
  const { createInterface } = require("node:readline");
  const input = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
  const session = createSession();
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      let body;
      try {
        body = await session.run(JSON.parse(line));
      } catch {
        body = { error: "invalid-json" };
      }
      if (body?.error) process.exitCode = 1;
      if (!process.stdout.write(JSON.stringify(body) + "\n")) {
        await new Promise((resolve) => process.stdout.once("drain", resolve));
      }
    }
  } finally {
    input.close();
    await session.close();
  }
}

function finish(result) {
  const body = resultBody(result);
  console.log(JSON.stringify(body, null, 2));
  if (result.status >= 400 || (body && body.error)) process.exitCode = 1;
}

function fail(error) {
  process.stdout.write(JSON.stringify(errorBody(error), null, 2) + "\n");
  process.exitCode = 1;
}

async function run(commandLine) {
  const firstWord = legacyCommandNames[commandLine[0]] || commandLine[0];
  if (firstWord === "session") return runSession();
  if (firstWord === "help") {
    console.log(fs.readFileSync(guidePath, "utf8"));
    return;
  }
  const localCommands = { start: async () => startResult(await runStart()), stop: runStop, restart: runRestart };
  if (Object.hasOwn(localCommands, firstWord)) {
    finish(await localCommands[firstWord]());
    return;
  }
  const request = buildRequest(commandLine);
  if (request.body && request.body.localScript) {
    runLocalScript(request.body.localScript, request.body.mode);
    return;
  }
  finish(request.route === "/status" ? await readStatus() : await runCommand(request));
}

if (require.main === module) {
  run(process.argv.slice(2)).catch(fail);
}

module.exports = {
  createSession,
  commandNames: Object.keys(commandBuilders),
  buildRequest,
  parseFlags,
  normalizeLegacyPayload,
  normalizeGroupName,
  targetFromArgument
};
