#!/usr/bin/env node
const fs = require("fs");
const http = require("http");
const path = require("path");

const bridgeHost = "127.0.0.1";
const bridgePort = 3939;
const defaultGroupName = "Ghostab";
const startWaitMs = 45000;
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
  ajuda: "help",
  guia: "help",
  preferencias: "settings"
};

const legacyActionNames = {
  ...legacyCommandNames,
  listar: "groups",
  mostrar: "show",
  "fechar-ponte": "close-bridge"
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
  forcarCdp: "forceCdp",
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

function sendRequest(method, route, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body), "utf8") : null;
    const headers = { host: bridgeHost + ":" + bridgePort };
    if (payload) {
      headers["content-type"] = "application/json; charset=utf-8";
      headers["content-length"] = String(payload.length);
    }
    const request = http.request({ host: bridgeHost, port: bridgePort, method, path: route, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (error) {
          json = { raw: text };
        }
        resolve({ status: response.statusCode, body: json });
      });
    });
    request.on("error", reject);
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
    if (argument === "--focus" || argument === "--focar") {
      focus = true;
      continue;
    }
    positional.push(argument);
  }
  return { positional, groupName, focus };
}

function isRef(value) {
  return /^ref_\d+$/.test(String(value || ""));
}

function word(value) {
  const text = String(value || "");
  return legacyWords[text] || text;
}

function tabIdFrom(value) {
  return value ? Number(value) : undefined;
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

const commandBuilders = {
  ping: () => ({ action: "ping" }),
  tabs: () => ({ action: "tabs" }),
  groups: () => ({ action: "groups" }),
  open: (rest) => ({ action: "open", url: rest[0], tabId: tabIdFrom(rest[1]), waitForLoad: true }),
  navigate: (rest) => ({ action: "navigate", url: rest[0], tabId: tabIdFrom(rest[1]), waitForLoad: true }),
  back: (rest) => ({ action: "back", tabId: tabIdFrom(rest[0]) }),
  forward: (rest) => ({ action: "forward", tabId: tabIdFrom(rest[0]) }),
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
  drag: (rest) => ({ action: "drag", sourceText: rest[0], targetText: rest[1], tabId: tabIdFrom(rest[2]) }),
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
    repeat: rest[2] ? Number(rest[2]) : undefined
  }),
  upload: (rest) => ({
    action: "upload",
    file: rest[0],
    ...(isRef(rest[1]) ? { ref: rest[1] } : { selector: rest[1] || 'input[type="file"]' }),
    tabId: tabIdFrom(rest[2])
  }),
  scroll: (rest) => (isRef(rest[0])
    ? { action: "scroll", ref: rest[0], tabId: tabIdFrom(rest[1]) }
    : { action: "scroll", direction: word(rest[0] || "down"), amount: rest[1] ? Number(rest[1]) : 3, tabId: tabIdFrom(rest[2]) }),
  wait: (rest) => {
    const target = String(rest[0] || "");
    return { action: "wait", ...(/^\d+$/.test(target) ? { ms: Number(target) } : { text: target }), tabId: tabIdFrom(rest[1]) };
  },
  "wait-for-network": (rest) => ({ action: "wait-for-network", tabId: tabIdFrom(rest[0]), idleMs: rest[1] ? Number(rest[1]) : 500 }),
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
  close: (rest) => ({ action: "close", tabId: Number(rest[0]) }),
  batch: (rest) => {
    const content = normalizeLegacyPayload(readJsonFile(rest[0]));
    const body = Array.isArray(content) ? { steps: content } : content;
    return { ...body, action: "batch", tabId: rest[1] ? Number(rest[1]) : body.tabId };
  },
  js: (rest) => ({ action: "js", code: readCode(rest[0]), tabId: tabIdFrom(rest[1]) }),
  settings: (rest) => {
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
    const enabledWords = ["on", "true", "1", "ligar", "ligado"];
    if (!rest[0]) return { action: "settings" };
    const key = settingKeys[rest[0]] || rest[0];
    const rawValue = rest.slice(1).join(" ");
    return { action: "settings", key, value: switchKeys.has(key) ? enabledWords.includes(rawValue.toLowerCase()) : rawValue };
  },
  "silent-debugger": (rest) => ({ localScript: "silent-debugger.cjs", mode: rest[0] || "status" }),
  "record-start": (rest) => ({ action: "record-start", tabId: tabIdFrom(rest[0]) }),
  "record-stop": (rest) => ({ action: "record-stop", file: rest[0], tabId: tabIdFrom(rest[1]) }),
  reload: () => ({ action: "reload" }),
  json: (rest) => normalizeLegacyPayload(String(rest[0] || "").startsWith("@")
    ? readJsonFile(String(rest[0]).slice(1))
    : JSON.parse(rest.join(" ")))
};

const commandsWithoutGroup = new Set(["ping", "groups", "detach-all", "close", "reload", "settings"]);

function buildRequest(args) {
  const { positional, groupName, focus } = parseFlags(args);
  const [rawCommand, ...rest] = positional;
  const commandName = legacyCommandNames[rawCommand] || rawCommand;
  if (!commandName || commandName === "status") return { route: "/status", method: "GET" };
  const builder = commandBuilders[commandName];
  const body = builder ? builder(rest) : { action: commandName };
  if (!commandsWithoutGroup.has(commandName)) {
    if (groupName && !body.groupName) body.groupName = groupName;
    if (focus && body.focus === undefined) body.focus = true;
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

async function ensureReady(waitMs) {
  let bridge = "running";
  let status = await sendRequest("GET", "/status").catch(() => null);
  if (!status) {
    startBridge();
    bridge = "started";
  }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    status = await sendRequest("GET", "/status").catch(() => null);
    if (status && status.body && status.body.connected) return { ready: true, bridge };
    await sleep(1000);
  }
  return { ready: false, bridge, error: status ? "extension-disconnected" : "bridge-not-started" };
}

async function runStart() {
  const readiness = await ensureReady(startWaitMs);
  if (!readiness.ready) {
    return {
      ...readiness,
      fix: readiness.error === "extension-disconnected"
        ? "A ponte está no ar, mas a extensão não respondeu. Confira se o Chrome está aberto e se a extensão Ghostab está ativa em chrome://extensions (pasta " + __dirname + ")."
        : "Não foi possível subir a ponte na porta 3939. Veja se outra aplicação usa essa porta."
    };
  }
  const ping = await sendRequest("POST", "/command", { action: "ping" });
  const current = await sendRequest("POST", "/command", { action: "settings" });
  return {
    ...readiness,
    version: ping.body && ping.body.version,
    settings: current.body && current.body.settings,
    guide: guidePath,
    nextStep: "Rode: node cli.cjs open <URL> --group \"<assunto>\""
  };
}

async function runCommand(request) {
  const firstTry = await sendRequest(request.method, request.route, request.body).catch(() => null);
  if (firstTry) return firstTry;
  const readiness = await ensureReady(startWaitMs);
  if (!readiness.ready) return { status: 503, body: readiness };
  return sendRequest(request.method, request.route, request.body);
}

function finish(result) {
  console.log(JSON.stringify(result.body, null, 2));
  if (result.status >= 400 || (result.body && result.body.error)) process.exit(1);
}

if (require.main === module) {
  const commandLine = process.argv.slice(2);
  const firstWord = legacyCommandNames[commandLine[0]] || commandLine[0];
  if (firstWord === "help") {
    console.log(fs.readFileSync(guidePath, "utf8"));
  } else if (firstWord === "start") {
    runStart()
      .then((body) => finish({ status: body.ready ? 200 : 503, body: body.ready ? body : { ...body, error: body.error } }))
      .catch((error) => {
        console.error(JSON.stringify({ error: error.message }));
        process.exit(1);
      });
  } else {
    const request = buildRequest(commandLine);
    if (request.body && request.body.localScript) {
      runLocalScript(request.body.localScript, request.body.mode);
    } else {
      runCommand(request)
        .then(finish)
        .catch((error) => {
          console.error(JSON.stringify({ error: error.message }));
          process.exit(1);
        });
    }
  }
}

module.exports = {
  buildRequest,
  parseFlags,
  normalizeLegacyPayload,
  normalizeGroupName,
  targetFromArgument
};
