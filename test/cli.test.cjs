const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const cli = require("../cli.cjs");
const sourceDir = path.join(__dirname, "..");

// Roda uma cópia do CLI em outra porta: um teste nunca pode falar com a ponte que está em uso. As esperas ficam curtas.
// O código em preload roda antes dela. use recebe também o caminho da cópia, para quem precisa das funções dela.
async function withCliOnPort(port, use, preload = "") {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ghostab-cli-"));
  const script = path.join(workDir, "cli.cjs");
  const setup = path.join(workDir, "setup.cjs");
  const runCli = (...args) => new Promise((resolve) => {
    execFile(process.execPath, ["--require", setup, script, ...args], (error, stdout) => resolve({ code: error ? error.code : 0, body: JSON.parse(stdout) }));
  });
  try {
    fs.writeFileSync(setup, preload);
    for (const name of ["package.json", "bridge.cjs"]) fs.copyFileSync(path.join(sourceDir, name), path.join(workDir, name));
    const source = fs.readFileSync(path.join(sourceDir, "cli.cjs"), "utf8")
      .replaceAll("3939", String(port))
      .replace("startWaitMs = 45000", "startWaitMs = 1500")
      .replace("answerLimitMs = 5000", "answerLimitMs = 500");
    fs.writeFileSync(script, source);
    await use(runCli, script);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

// Põe no lugar da ponte um servidor de mentira; answer recebe a rota, o comando e a resposta a preencher.
async function withFakeBridge(t, answer, use) {
  const fake = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      answer(request.url, text ? JSON.parse(text) : null, response);
    });
  });
  const listening = await new Promise((resolve) => {
    fake.once("error", () => resolve(false));
    fake.listen(0, "127.0.0.1", () => resolve(true));
  });
  if (!listening) {
    t.skip("sem permissão para abrir porta local");
    return;
  }
  try {
    await withCliOnPort(fake.address().port, use);
  } finally {
    fake.close();
    fake.closeAllConnections?.();
  }
}

const build = (...args) => cli.buildRequest(args).body;

test("--tab reaches every command that acts on a tab", () => {
  const withoutTab = new Set(["ping", "tabs", "groups", "detach-all", "settings", "silent-debugger", "reload", "close-bridge"]);
  const steps = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ghostab-cli-")), "steps.json");
  fs.writeFileSync(steps, "[]");
  const firstArgument = { batch: steps, json: '{"action":"tree"}' };
  try {
    for (const name of cli.commandNames) {
      const expected = withoutTab.has(name) ? undefined : 42;
      const args = firstArgument[name] ? [name, firstArgument[name]] : [name];
      assert.equal(build(...args, "--tab", "42").tabId, expected, name);
      assert.equal(build("--tab=42", ...args).tabId, expected, name);
    }
  } finally {
    fs.rmSync(path.dirname(steps), { recursive: true });
  }
});

test("--tab keeps the other arguments in place", () => {
  const { tabId, repeat, key } = build("key", "ArrowDown", "5", "--tab", "42");
  assert.deepEqual([tabId, repeat, key], [42, 5, "ArrowDown"]);
  assert.deepEqual([build("click", "Salvar", "double", "--tab", "42").doubleClick, build("tree", "interactive", "--tab", "42").filter], [true, "interactive"]);
  assert.equal(build("fill", "Nome", "Ana", "human", "--tab", "42").humanLike, true);
  assert.deepEqual(build("select", "ref_3", "Bahia", "42"), { action: "select", ref: "ref_3", option: "Bahia", tabId: 42, search: false });
  assert.equal(build("wait-for-network", "800", "--tab", "42").idleMs, 800);
  assert.deepEqual(build("scroll", "down", "5", "--tab", "42"), { action: "scroll", direction: "down", amount: 5, tabId: 42 });
  assert.equal(build("scroll", "ref_3", "--tab", "42").tabId, 42);
  const repeated = build("key", "Tab", "42", "3", "--tab", "42");
  assert.deepEqual([repeated.tabId, repeated.repeat], [42, 3]);
});

test("scroll accepts the tab id without an amount", () => {
  assert.deepEqual(cli.buildRequest(["scroll", "down", "653206675"]).body, { action: "scroll", direction: "down", amount: 3, tabId: 653206675 });
  assert.deepEqual(cli.buildRequest(["scroll", "up", "5", "653206675"]).body, { action: "scroll", direction: "up", amount: 5, tabId: 653206675 });
  for (const amount of [5, 1500, 99999]) assert.deepEqual([build("scroll", "down", String(amount)).amount, build("scroll", "down", String(amount)).tabId], [amount, undefined]);
  assert.deepEqual(build("scroll", "down", "653206675", "--tab", "653206675"), { action: "scroll", direction: "down", amount: 3, tabId: 653206675 });
});

test("drag accepts text, refs and coordinates", () => {
  const body = cli.buildRequest(["drag", "ref_3", "120,340", "7"]).body;
  assert.deepEqual(body.origin, { ref: "ref_3" });
  assert.deepEqual(body.destination, { x: 120, y: 340 });
  assert.deepEqual(cli.buildRequest(["drag", "Card A", "Feito"]).body.origin, { text: "Card A" });
});

test("bad input is reported as JSON instead of reaching another tab", async () => {
  await withCliOnPort(1, async (runCli) => {
    const [badTab, badJson, badCommand] = await Promise.all([
      runCli("click", "Salvar", "abc"),
      runCli("json", "{quebrado"),
      runCli("clik", "Salvar")
    ]);
    assert.deepEqual([badTab.code, badTab.body.error], [1, "invalid-tab-id"]);
    assert.equal(badJson.code, 1);
    assert.ok(badJson.body.error);
    assert.equal(badCommand.body.error, "unknown-command");
  });
});

// Faz toda conexão do CLI falhar com este código, haja ponte ou não, também num sandbox.
const failToConnect = (code) => `require("node:net").Socket.prototype.connect = function () {
  const error = Object.assign(new Error("connect ${code} 127.0.0.1"), { code: "${code}", syscall: "connect" });
  process.nextTick(() => this.destroy(error));
  return this;
};`;

test("status only looks: it reports a stopped bridge instead of starting one", async () => {
  await withCliOnPort(1, async (runCli) => {
    const { code, body } = await runCli("status");
    assert.deepEqual([code, body.error, body.connected], [1, "bridge-not-running", false]);
  }, failToConnect("ECONNREFUSED"));
});

// Num sandbox o sistema nega a conexão.
test("a denied connection is not taken for a stopped bridge", async () => {
  await withCliOnPort(1, async (runCli) => {
    const answers = await Promise.all([["status"], ["start"], ["stop"], ["restart"], ["ping"]].map((args) => runCli(...args)));
    for (const { code, body } of answers) assert.deepEqual([code, body.error, /sandbox/.test(body.fix)], [1, "bridge-unreachable", true]);
  }, failToConnect("EPERM"));
});

// A ponte de mentira diz que está conectada e cai ao receber o comando: um CLI que repetisse mandaria o clique de novo.
for (const [moment, drop] of [
  ["before answering", (response) => response.socket.destroy()],
  ["in the middle of the answer", (response) => {
    response.writeHead(200, { "content-length": "100" });
    response.write('{"ok":', () => response.socket.destroy());
  }]
]) {
  test("a command is never sent twice when the bridge drops " + moment, async (t) => {
    let commands = 0;
    const flaky = (route, command, response) => {
      if (route !== "/command") return response.end('{"connected":true}');
      commands += 1;
      return drop(response);
    };
    await withFakeBridge(t, flaky, async (runCli) => {
      const { code, body } = await runCli("click", "Pagar", "7");
      assert.deepEqual([code, body.error, commands], [1, "bridge-connection-lost", 1]);
    });
  });
}

test("giving up on a command closes its connection, which is what stops it in the browser", async (t) => {
  const controller = new AbortController();
  let markClosed;
  const closed = new Promise((resolve) => { markClosed = resolve; });
  const neverAnswers = (route, command, response) => {
    response.on("close", () => markClosed(true));
    controller.abort();
  };
  await withFakeBridge(t, neverAnswers, async (runCli, script) => {
    require(script).runCommand({ method: "POST", route: "/command", body: { action: "text", timeoutMs: 3000 }, signal: controller.signal });
    const tooLong = new Promise((resolve) => { setTimeout(resolve, 1500, false); });
    assert.ok(await Promise.race([closed, tooLong]), "a conexão continuou aberta");
  });
});

test("another application on the port is not taken for the bridge", async (t) => {
  await withFakeBridge(t, (route, command, response) => response.end("<!DOCTYPE html><p>minha app</p>"), async (runCli) => {
    const answers = await Promise.all([["status"], ["start"], ["stop"], ["ping"], ["click", "Pagar"]].map((args) => runCli(...args)));
    for (const { code, body } of answers) assert.deepEqual([code, body.error, Boolean(body.fix)], [1, "port-in-use", true]);
  });
  await withFakeBridge(t, (route, command, response) => response.end('{"ok":true}'), async (runCli) => {
    const answers = await Promise.all([["status"], ["start"], ["stop"]].map((args) => runCli(...args)));
    for (const { code, body } of answers) assert.deepEqual([code, body.error], [1, "port-in-use"]);
  });
});

test("a frozen bridge is reported instead of being waited for", async (t) => {
  await withFakeBridge(t, () => {}, async (runCli) => {
    const answers = await Promise.all([["status"], ["start"], ["stop"], ["restart"]].map((args) => runCli(...args)));
    for (const { code, body } of answers) assert.deepEqual([code, body.error, Boolean(body.fix)], [1, "bridge-not-responding", true]);
  });
});

test("start is ready only when the extension answers", async (t) => {
  const silent = (route, command, response) => response.end(route === "/status" ? '{"connected":true}' : '{"error":"timed-out"}');
  await withFakeBridge(t, silent, async (runCli) => {
    const { code, body } = await runCli("start");
    assert.deepEqual([code, body.ready, body.error, Boolean(body.fix)], [1, false, "extension-disconnected", true]);
  });
});

test("start says what is outdated", async (t) => {
  const { version } = require("../package.json");
  const versions = { bridge: "1.0.0", extension: "1.0.0" };
  const answer = (route, command, response) => response.end(JSON.stringify(route === "/status"
    ? { connected: true, version: versions.bridge }
    : { ok: true, version: versions.extension, settings: {} }));
  await withFakeBridge(t, answer, async (runCli) => {
    const old = (await runCli("start")).body;
    assert.deepEqual([old.ready, /restart e .*reload/.test(old.outdated)], [true, true]);
    versions.bridge = version;
    assert.match((await runCli("start")).body.outdated, /rode: node cli\.cjs reload$/);
    versions.extension = version;
    assert.equal((await runCli("start")).body.outdated, undefined);
  });
});

test("settings asks for a value instead of erasing what is saved", () => {
  assert.throws(() => build("settings", "protected-hosts"), /value-required/);
  assert.throws(() => build("settings", "cursor"), /value-required/);
  assert.throws(() => build("settings", "cursor", "talvez"), /invalid-value/);
  assert.deepEqual(build("settings", "protected-hosts", "--clear"), { action: "settings", key: "protectedHosts", value: "" });
  assert.equal(build("settings", "protected-hosts", "").value, "");
  assert.equal(build("settings", "protected-hosts", "a.com,", "b.com").value, "a.com, b.com");
  assert.deepEqual([build("settings", "cursor", "sim").value, build("settings", "labels", "OFF").value], [true, false]);
  assert.deepEqual(build("settings", "reset"), { action: "settings", key: "reset" });
});

test("a relative path starts at the folder where the CLI was called", () => {
  const here = (name) => path.join(process.cwd(), name);
  assert.equal(build("screenshot", "tela.png", "7").file, here("tela.png"));
  assert.equal(build("upload", "nota.pdf", "ref_1", "7").file, here("nota.pdf"));
  const { steps } = build("json", JSON.stringify({ action: "batch", steps: [{ action: "upload", files: ["a.txt", "b.txt"] }, { action: "ping" }] }));
  assert.deepEqual(steps[0].files, [here("a.txt"), here("b.txt")]);
});
