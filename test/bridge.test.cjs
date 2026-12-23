const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { server, extensionId, allowedImagePath, validateUploadFiles, commandTimeoutMs } = require("../bridge.cjs");

const extensionOrigin = "chrome-extension://" + extensionId;
const jsonType = { "content-type": "application/json" };

function call(route, { method = "POST", body, headers = {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1", port: server.address().port, path: route, method, signal,
      headers: { host: "127.0.0.1:3939", ...headers }
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: response.statusCode, body: text ? JSON.parse(text) : null });
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}

const poll = (query = "") => call("/poll" + query, { headers: { origin: extensionOrigin } });
const reply = (body) => call("/reply", { headers: { ...jsonType, origin: extensionOrigin }, body: JSON.stringify(body) });
const command = (body, options) => call("/command", { headers: jsonType, body: JSON.stringify(body), ...options });
const isPending = async (id) => (await call("/pending?id=" + id, { headers: { origin: extensionOrigin } })).body.pending;
const queueSize = async () => (await call("/status", { method: "GET" })).body.pending;

// Sem o prazo, uma regressão deixaria a suíte presa em vez de reprovar.
async function until(isReached) {
  const deadline = Date.now() + 5000;
  while (!(await isReached())) assert.ok(Date.now() < deadline, "a ponte não chegou ao estado esperado: " + isReached);
}

function withFolder(use) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ghostab-bridge-"));
  try {
    return use(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// Um cliente MCP pode iniciar a ponte sem passar o TMPDIR adiante.
test("the real temporary folder of macOS is allowed even when TMPDIR is missing", { skip: process.platform !== "darwin" }, () => {
  const { TMPDIR, ...env } = process.env;
  const script = "console.log(require(" + JSON.stringify(require.resolve("../bridge.cjs")) + ").buildAllowedImageDirs([]).join('\\n'))";
  assert.match(execFileSync(process.execPath, ["-e", script], { env, encoding: "utf8" }), /^\/var\/folders\//m);
});

test("links do not take an image out of the allowed folder nor hide the folder", (t) => {
  withFolder((folder) => {
    const allowed = path.join(folder, "liberada");
    const shortcut = path.join(folder, "atalho");
    fs.mkdirSync(allowed);
    try {
      fs.symlinkSync(path.join(folder, "fora.png"), path.join(allowed, "link.png"));
      fs.symlinkSync(path.join(folder, "pasta-fora"), path.join(allowed, "pasta"));
      fs.symlinkSync(allowed, shortcut);
    } catch (error) {
      t.skip("sem permissão para criar link");
      return;
    }
    assert.equal(allowedImagePath(path.join(allowed, "link.png"), [allowed]), null);
    assert.equal(allowedImagePath(path.join(allowed, "pasta", "tela.png"), [allowed]), null);
    assert.ok(allowedImagePath(path.join(allowed, "nova", "tela.png"), [allowed]));
    const notCreatedYet = path.join(shortcut, "nova");
    assert.ok(allowedImagePath(path.join(notCreatedYet, "tela.png"), [notCreatedYet]));
  });
});

test("upload refuses keys, environment files and exported passwords", () => {
  withFolder((folder) => {
    const isAccepted = (name) => {
      fs.writeFileSync(path.join(folder, name), "x");
      return Boolean(validateUploadFiles(path.join(folder, name), [folder]));
    };
    const secrets = ["id_ecdsa", "prod.env", "chave.p8", "putty.ppk", "loja.jks", "Chrome Passwords.csv", "senhas.txt"];
    assert.deepEqual(secrets.filter(isAccepted), []);
    assert.deepEqual(["notas.txt", "ambiente.pdf", "keynote.png"].filter(isAccepted), ["notas.txt", "ambiente.pdf", "keynote.png"]);
  });
});

test("every command has a limit", () => {
  assert.equal(commandTimeoutMs({ action: "click" }), 25000);
  assert.equal(commandTimeoutMs({ action: "click", timeoutMs: 999999 }), 60000);
  assert.equal(commandTimeoutMs({ action: "batch", timeoutMs: 999999 }), 300000);
  assert.equal(commandTimeoutMs({ action: "wait", timeoutMs: 1 }), 2000);
});

test("bridge", async (t) => {
  const listening = await new Promise((resolve) => {
    server.removeAllListeners("error");
    server.once("error", () => resolve(false));
    server.listen(0, "127.0.0.1", () => resolve(true));
  });
  if (!listening) {
    t.skip("sem permissão para abrir porta local");
    return;
  }

  await t.test("delivers the command with its remaining time and returns the reply", async () => {
    const pending = command({ action: "tabs", timeoutMs: 5000 });
    const { body: item } = await poll();
    assert.equal(item.command.action, "tabs");
    assert.ok(item.limitMs > 4000 && item.limitMs <= 5000);
    assert.equal(await isPending(item.id), true);
    await reply({ id: item.id, response: { ok: true, n: 1 } });
    assert.deepEqual((await pending).body, { ok: true, n: 1 });
    assert.equal(await isPending(item.id), false);
  });

  await t.test("tells the extension when the client of a delivered command gave up", async () => {
    const abort = new AbortController();
    const abandoned = command({ action: "batch", steps: [{ action: "tabs" }] }, { signal: abort.signal }).catch(() => "aborted");
    const { body: item } = await poll();
    abort.abort();
    assert.equal(await abandoned, "aborted");
    await until(async () => !(await isPending(item.id)));
    assert.equal((await call("/pending?id=" + item.id)).status, 403);
  });

  await t.test("drops a queued command when its client gives up", async () => {
    const abort = new AbortController();
    const abandoned = command({ action: "click", text: "Pagar" }, { signal: abort.signal }).catch(() => "aborted");
    await until(async () => (await queueSize()) === 1);
    abort.abort();
    assert.equal(await abandoned, "aborted");
    await until(async () => (await queueSize()) === 0);
    const next = command({ action: "tabs" });
    const { body: item } = await poll();
    assert.equal(item.command.action, "tabs");
    await reply({ id: item.id, response: { ok: true } });
    await next;
  });

  await t.test("answers 413 to an oversized command and refuses browser origins", async () => {
    // Com connection: close, padrão do Node 18, responder antes do fim do corpo cortaria o cliente no meio da escrita.
    const body = JSON.stringify({ action: "js", code: "x".repeat(20 * 1024 * 1024) });
    const big = await call("/command", { headers: { ...jsonType, connection: "close" }, body });
    assert.equal(big.status, 413);
    assert.equal(big.body.error, "body-too-large");
    const evil = { ...jsonType, origin: "https://evil.example" };
    assert.equal((await call("/command", { headers: evil, body: "{}" })).status, 403);
    assert.equal((await call("/shutdown", { headers: evil, body: "{}" })).status, 403);
    assert.equal((await call("/status", { method: "GET", headers: { host: "evil.example" } })).status, 403);
  });

  await t.test("refuses files outside the allowed folders, alone or inside a batch, before queueing anything", async () => {
    const secret = path.join(os.homedir(), ".ssh", "id_rsa");
    const upload = { action: "upload", files: [secret] };
    const shot = { action: "screenshot", file: path.join(os.homedir(), "tela.png") };
    const cases = [
      [upload, "upload-file-invalid-or-not-allowed"],
      [shot, "image-path-not-allowed"],
      [{ action: "record-stop", file: shot.file }, "image-path-not-allowed"],
      [{ action: "batch", steps: [{ action: "ping" }, upload] }, "upload-file-invalid-or-not-allowed", 2],
      [{ action: "batch", steps: [shot] }, "image-path-not-allowed", 1],
      [{ action: "batch", steps: [{ ...upload, action: ["upload"] }] }, "invalid-step", 1],
      [{ action: "batch", steps: [null] }, "invalid-step", 1],
      [{ action: ["upload"], files: [secret] }, "action-required"]
    ];
    for (const [body, error, step] of cases) {
      const answer = await command({ ...body, timeoutMs: 2000 });
      assert.deepEqual([answer.status, answer.body.error, answer.body.step], [400, error, step]);
    }
    const [shotHint, uploadHint] = (await Promise.all([command(shot), command({ action: "batch", steps: [upload] })])).map(({ body }) => String(body.hint));
    assert.ok(shotHint.includes(os.tmpdir()) && !shotHint.includes("Downloads"), shotHint);
    assert.ok(uploadHint.includes(os.tmpdir()) && uploadHint.includes("Downloads"), uploadHint);
    assert.equal(await queueSize(), 0);
  });

  await t.test("writes the image of each step where it was asked and leaves it out of the reply", async () => {
    const file = path.join(os.tmpdir(), "ghostab-bridge-" + process.pid + ".png");
    const image = Buffer.from("imagem");
    const pending = command({ action: "batch", steps: [{ action: "ping" }, { action: "screenshot", file }] });
    const { body: item } = await poll();
    await reply({ id: item.id, response: { ok: true, results: [{ ok: true }, { ok: true, imageBase64: image.toString("base64") }] } });
    try {
      const { results } = (await pending).body;
      assert.deepEqual(results, [{ ok: true }, { ok: true, file: fs.realpathSync(file), bytes: image.length }]);
      assert.deepEqual(fs.readFileSync(file), image);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  await t.test("only the extension takes commands and answers them", async () => {
    const pending = command({ action: "tabs" });
    const page = { ...jsonType, origin: "https://evil.example" };
    for (const headers of [page, jsonType]) {
      assert.equal((await call("/poll", { headers })).status, 403);
      assert.equal((await call("/reply", { headers, body: "{}" })).status, 403);
    }
    const { body: item } = await poll();
    const plainText = { "content-type": "text/plain", origin: extensionOrigin };
    assert.equal((await call("/reply", { headers: plainText, body: JSON.stringify({ id: item.id, response: {} }) })).status, 403);
    assert.equal((await call("/command", { headers: { "content-type": "text/plain" }, body: '{"action":"tabs"}' })).status, 415);
    await reply({ id: item.id, response: { ok: true } });
    assert.deepEqual((await pending).body, { ok: true });
  });

  await t.test("a poll can ask for a short wait", async () => {
    const startedAt = Date.now();
    assert.deepEqual((await poll("?wait=50")).body, { noop: true });
    assert.ok(Date.now() - startedAt < 5000);
  });

  await t.test("shutdown stops the server", async () => {
    const closed = new Promise((resolve) => server.once("close", resolve));
    const answer = await call("/shutdown", { headers: jsonType, body: "{}" });
    assert.equal(answer.body.stopped, true);
    await closed;
  });
});
