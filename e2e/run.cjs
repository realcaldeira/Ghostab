#!/usr/bin/env node
// Bancada de ponta a ponta num Chrome isolado: copia o projeto, troca a porta da ponte e usa um perfil temporário.
// Uso: npm run test:e2e            (CHROME_PATH aponta para um Chrome for Testing ou Chromium)
//      node e2e/run.cjs 1/3        roda só a primeira de três partes
//      E2E_ONLY=drag npm run ...   roda só as checagens cujo nome contém o texto
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { startPages } = require("./pages.cjs");
const { checks } = require("./checks.cjs");

const sourceDir = path.resolve(process.env.GHOSTAB_SOURCE || path.join(__dirname, ".."));
const firstPort = Number(process.env.GHOSTAB_E2E_PORT) || 3940;
const originalPort = 3939;
const defaultShards = 3;
const checkLimitMs = 60000;
const chromeStartMs = 40000;
const interruptions = ["SIGINT", "SIGTERM", "SIGHUP"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
  const chosen = process.env.CHROME_PATH;
  if (chosen && !fs.existsSync(chosen)) throw new Error("CHROME_PATH aponta para um arquivo que não existe: " + chosen);
  if (chosen) return chosen;
  const cacheDir = path.join(os.homedir(), ".cache", "puppeteer", "chrome");
  const newestFirst = (a, b) => b.localeCompare(a, "en", { numeric: true });
  const builds = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).sort(newestFirst) : [];
  const macBinary = path.join("Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
  for (const build of builds) {
    const candidates = [
      path.join(cacheDir, build, "chrome-mac-arm64", macBinary),
      path.join(cacheDir, build, "chrome-mac-x64", macBinary),
      path.join(cacheDir, build, "chrome-linux64", "chrome"),
      path.join(cacheDir, build, "chrome-win64", "chrome.exe")
    ];
    const found = candidates.find((candidate) => fs.existsSync(candidate));
    if (found) return found;
  }
  throw new Error("Chrome for Testing não encontrado; defina CHROME_PATH ou rode: npx @puppeteer/browsers install chrome --path ~/.cache/puppeteer");
}

function copyApp(appDir, port) {
  fs.mkdirSync(appDir);
  for (const name of fs.readdirSync(sourceDir)) {
    const from = path.join(sourceDir, name);
    if (name.startsWith(".") || !fs.statSync(from).isFile()) continue;
    const content = fs.readFileSync(from);
    const textual = /\.(c?js|json|html)$/.test(name);
    fs.writeFileSync(path.join(appDir, name), textual ? content.toString("utf8").replaceAll(String(originalPort), String(port)) : content);
  }
}

// Fala direto com a ponte: o status do CLI subiria outra nas versões antigas.
function readBridgeStatus(port) {
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch (error) {
      return { pid: "outra aplicação" };
    }
  };
  return new Promise((resolve) => {
    http.get({ host: "127.0.0.1", port, path: "/status" }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(parse(Buffer.concat(chunks).toString("utf8"))));
    }).on("error", () => resolve({}));
  });
}

// Troca mensagens JSON por um par de canais, cada uma terminada em end. send devolve o id e a resposta.
function connect(output, input, end) {
  const waiting = new Map();
  let unread = "";
  output.on("error", () => {});
  input.setEncoding("utf8");
  input.on("data", (chunk) => {
    const messages = (unread + chunk).split(end);
    unread = messages.pop();
    for (const { id, result } of messages.map((message) => JSON.parse(message))) {
      if (waiting.has(id)) waiting.get(id)(result || {});
    }
  });
  const post = (message) => output.write(JSON.stringify(message) + end);
  const send = (message) => {
    const id = waiting.size + 1;
    const reply = new Promise((resolve) => waiting.set(id, resolve));
    post({ id, ...message });
    return { id, reply };
  };
  return { post, send };
}

// Fala com o servidor MCP como um cliente. A resposta de call traz também json, o primeiro texto já interpretado.
function connectMcp({ stdin, stdout }) {
  const { post, send } = connect(stdin, stdout, "\n");
  const start = (name, args) => {
    const { id, reply } = send({ jsonrpc: "2.0", method: "tools/call", params: { name, arguments: args } });
    const cancel = () => post({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
    return { cancel, result: reply.then((result) => ({ ...result, json: JSON.parse(result.content[0].text) })) };
  };
  return { start, call: (name, args) => start(name, args).result };
}

// Fala com o Chrome pelo pipe de depuração: os descritores 3 e 4.
function connectDebugger(chrome) {
  const connection = connect(chrome.stdio[3], chrome.stdio[4], "\0");
  const send = (method, params, sessionId) => connection.send({ method, params, sessionId }).reply;
  const evaluateIn = async (targetId, expression) => {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const answer = await send("Runtime.evaluate", { expression, awaitPromise: true }, sessionId);
    await send("Target.detachFromTarget", { sessionId });
    return Boolean(answer.result) && !answer.exceptionDetails;
  };
  return { send, evaluateIn };
}

// Sem o modo do desenvolvedor, o Chrome desativa a extensão no primeiro reload, e só a página chrome://extensions o liga.
async function enableDeveloperMode({ send, evaluateIn }) {
  const { targetId } = await send("Target.createTarget", { url: "chrome://extensions" });
  const enable = "chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })";
  while (!(await evaluateIn(targetId, enable))) await sleep(50);
  await send("Target.closeTarget", { targetId });
}

// O zoom do navegador só muda por dentro da extensão.
async function setZoom({ send, evaluateIn }, tabId, factor) {
  const { targetInfos } = await send("Target.getTargets");
  const extension = targetInfos.find(({ type, url }) => type === "service_worker" && url.endsWith("/background.js"));
  await evaluateIn(extension.targetId, "chrome.tabs.setZoom(" + tabId + ", " + factor + ")");
}

function createCli(appDir) {
  const script = path.join(appDir, "cli.cjs");
  const start = (...args) => spawn(process.execPath, [script, ...args.map(String)], { stdio: "ignore" });
  const cli = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [script, ...args.map(String)], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      try {
        resolve(JSON.parse(stdout));
      } catch (parseError) {
        resolve({ error: "not-json", stdout: stdout.slice(0, 300), stderr: stderr.slice(0, 300) });
      }
    });
  });
  return { cli, start };
}

// Tudo o que a bancada cria: processos, páginas e pasta temporária. Some no fim ou quando alguém interrompe.
function createWorkspace() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ghostab-e2e-"));
  const children = [];
  const removeFiles = () => fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  for (const signal of interruptions) {
    process.on(signal, () => {
      for (const child of children) child.kill("SIGKILL");
      removeFiles();
      process.exit(130);
    });
  }
  return {
    workDir,
    launch(command, args, stdio = "ignore") {
      const child = spawn(command, args, { stdio });
      child.on("error", (error) => console.error("e2e: " + error.message));
      children.push(child);
      return child;
    },
    async dispose() {
      const exits = children.map((child) => new Promise((resolve) => {
        const neverStarted = child.pid === undefined;
        if (neverStarted || child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once("exit", resolve);
      }));
      for (const child of children) child.kill();
      await Promise.race([Promise.all(exits), sleep(5000)]);
      removeFiles();
    }
  };
}

async function runCheck({ page, run }, tools) {
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve("passou de " + checkLimitMs / 1000 + " s"), checkLimitMs);
  });
  const attempt = async () => {
    await tools.cli("navigate", tools.base + page, tools.tab);
    return run(tools);
  };
  const problem = await Promise.race([attempt().catch((error) => error.message), limit]);
  clearTimeout(timer);
  return problem;
}

async function runShard(shardIndex, shardCount) {
  const chromePath = findChrome();
  const port = firstPort + shardIndex - 1;
  if (port === originalPort) throw new Error("a porta " + port + " é a da ponte de verdade; use outra em GHOSTAB_E2E_PORT");
  const only = String(process.env.E2E_ONLY || "").toLowerCase();
  const matching = checks.filter((item) => item.name.toLowerCase().includes(only));
  if (!matching.length) throw new Error("nenhuma checagem tem no nome: " + only);
  const selected = matching.filter((item, index) => index % shardCount === shardIndex - 1);
  if (!selected.length) return 0;

  const workspace = createWorkspace();
  const { workDir } = workspace;
  const appDir = path.join(workDir, "app");
  let pages = null;
  let failed = 0;
  try {
    pages = await startPages();
    copyApp(appDir, port);
    const { cli, start } = createCli(appDir);
    const bridge = workspace.launch(process.execPath, [path.join(appDir, "bridge.cjs")]);
    const chrome = workspace.launch(chromePath, [
      "--headless=new", "--no-first-run", "--no-default-browser-check", "--use-mock-keychain",
      "--user-data-dir=" + path.join(workDir, "profile"), "--remote-debugging-pipe",
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "--load-extension=" + appDir, "about:blank"
    ], ["ignore", "ignore", "ignore", "pipe", "pipe"]);
    const debug = connectDebugger(chrome);
    let canReload = false;
    enableDeveloperMode(debug).then(() => {
      canReload = true;
    });
    const isConnected = async () => {
      const status = await readBridgeStatus(port);
      if (status.pid && status.pid !== bridge.pid) throw new Error("a porta " + port + " já está em uso por outro processo");
      return status.connected;
    };
    const deadline = Date.now() + chromeStartMs;
    while (!canReload || !(await isConnected())) {
      if (Date.now() > deadline) throw new Error("o Chrome de teste não ficou pronto: modo do desenvolvedor " + canReload + ", extensão conectada " + Boolean(await isConnected()));
      await sleep(250);
    }

    const opened = await cli("open", pages.base + "/two", "--group", "e2e");
    if (!opened.tabId) throw new Error("open falhou: " + JSON.stringify(opened));
    const tab = opened.tabId;
    const tools = {
      cli, start, tab, workDir,
      mcp: connectMcp(workspace.launch(process.execPath, [path.join(appDir, "mcp.cjs")], ["pipe", "pipe", "inherit"])),
      base: pages.base,
      server: pages.state,
      json: (payload) => cli("json", JSON.stringify(payload)),
      js: async (code, tabId = tab) => (await cli("js", code, tabId)).value,
      setZoom: (factor) => setZoom(debug, tab, factor),
      writeJson(name, content) {
        const file = path.join(workDir, name);
        fs.writeFileSync(file, JSON.stringify(content));
        return file;
      }
    };
    for (const item of selected) {
      const problem = await runCheck(item, tools);
      if (problem) failed += 1;
      console.log((problem ? "FALHA " : "ok    ") + item.name + (problem ? " -> " + problem : ""));
      if (problem && !(await isConnected())) throw new Error("a extensão desconectou em: " + item.name);
    }
  } finally {
    await workspace.dispose();
    if (pages) pages.stop();
  }
  console.log("parte " + shardIndex + "/" + shardCount + ": " + (selected.length - failed) + " de " + selected.length + " checagens aprovadas");
  return failed;
}

// Sem argumento, divide as checagens entre Chromes isolados que rodam ao mesmo tempo.
function runAllShards() {
  const shards = [];
  for (let index = 1; index <= defaultShards; index += 1) {
    const shard = spawn(process.execPath, [__filename, index + "/" + defaultShards], { stdio: "inherit" });
    shard.on("exit", (code) => {
      if (code !== 0) process.exitCode = 1;
    });
    shards.push(shard);
  }
  for (const signal of interruptions) {
    process.on(signal, () => shards.forEach((shard) => shard.kill(signal)));
  }
}

const [shardIndex, shardCount] = String(process.argv[2] || "").split("/").map(Number);
if (shardCount > 0) {
  runShard(shardIndex, shardCount)
    .then((failed) => {
      if (failed) process.exitCode = 1;
    })
    .catch((error) => {
      console.error("e2e: " + error.message);
      process.exitCode = 1;
    });
} else {
  runAllShards();
}
