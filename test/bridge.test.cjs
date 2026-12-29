const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { compactPng } = require("../png.cjs");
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

function pngChunk(type, bytes) {
  const chunk = Buffer.alloc(bytes.length + 12);
  chunk.writeUInt32BE(bytes.length, 0);
  chunk.write(type, 4);
  bytes.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((~crc) >>> 0, chunk.length - 4);
  return chunk;
}

function samplePng() {
  const header = Buffer.from("00000200000003200802000000", "hex");
  const rows = Buffer.alloc(800 * (512 * 3 + 1));
  for (let i = 0; i < 800; i++) rows[i * 1537 + 1] = i % 256;
  const data = zlib.deflateSync(rows, { level: 1 });
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", header),
    pngChunk("IDAT", data.subarray(0, 256)), pngChunk("IDAT", data.subarray(256)), pngChunk("IEND", Buffer.alloc(0))
  ]);
  return { png, rows };
}

test("compact PNGs preserve every scanline across multiple chunks and compression blocks", async () => {
  const { png, rows } = samplePng();
  const result = await compactPng(png, 2000);
  assert.ok(result.length < png.length);
  assert.deepEqual(result.subarray(0, 33), png.subarray(0, 33));
  assert.deepEqual(result.subarray(-12), png.subarray(-12));
  const data = result.subarray(41, -16);
  assert.deepEqual(result.subarray(33, -12), pngChunk("IDAT", data));
  assert.deepEqual(zlib.inflateSync(data), rows);
});

test("PNG compaction keeps the input on timeout, extra metadata, invalid data or excessive dimensions", async () => {
  const { png } = samplePng();
  const metadata = pngChunk("tEXt", Buffer.from("Title\0Screen"));
  const tagged = Buffer.concat([png.subarray(0, 33), metadata, png.subarray(33)]);
  const broken = Buffer.from(png);
  broken[50] ^= 255;
  const huge = Buffer.from(png);
  huge.writeUInt32BE(100000, 20);
  assert.equal(await compactPng(png, 0), png);
  for (const input of [tagged, broken, huge, png.subarray(0, 512), Buffer.from("jpeg")]) {
    assert.equal(await compactPng(input), input);
  }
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
    assert.equal(await queueSize(), 0);
  });

  await t.test("reports the final PNG size and keeps compression details out of the response", async () => {
    const file = path.join(os.tmpdir(), "ghostab-compact-" + process.pid + ".png");
    const { png } = samplePng();
    const pending = command({ action: "screenshot", file });
    const { body: item } = await poll();
    try {
      await reply({ id: item.id, response: { ok: true, format: "png", compactPng: true, imageBase64: png.toString("base64") } });
      const result = (await pending).body;
      const data = fs.readFileSync(file);
      assert.ok(data.length <= png.length);
      assert.deepEqual(result, { ok: true, format: "png", file: fs.realpathSync(file), bytes: data.length });
    } finally {
      fs.rmSync(file, { force: true });
    }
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

  await t.test("a stream checks the origin, delivers in order and ends at reload", async () => {
    assert.equal((await call("/poll?stream=1")).status, 403);
    const stream = await new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1", port: server.address().port, path: "/poll?stream=1", method: "POST",
        headers: { host: "127.0.0.1:3939", origin: extensionOrigin }
      }, resolve);
      request.on("error", reject);
      request.end();
    });
    assert.equal(stream.headers["content-type"], "application/x-ndjson");
    const first = command({ action: "click", text: "Café\nnext" });
    await until(async () => await queueSize() === 1);
    const second = command({ action: "reload" });
    let text = "";
    stream.setEncoding("utf8");
    for await (const chunk of stream) text += chunk;
    const [click, reload] = text.trim().split("\n").map(JSON.parse);
    assert.equal(click.command.text, "Café\nnext");
    assert.equal(reload.command.action, "reload");
    assert.ok(click.limitMs > 0 && click.id !== reload.id);
    await reply({ id: reload.id, response: { n: 2 } });
    await reply({ id: click.id, response: { n: 1 } });
    assert.deepEqual([(await first).body.n, (await second).body.n], [1, 2]);
    assert.equal((await call("/status", { method: "GET" })).body.waitingPollers, 0);
  });

  await t.test("an idle stream expires without consuming the next command", async () => {
    assert.equal((await poll("?stream=1&wait=50")).body, null);
    const pending = command({ action: "ping" });
    const { body } = await poll();
    await reply({ id: body.id, response: { ok: true } });
    assert.ok((await pending).body.ok);
  });

  await t.test("serves no page and keeps no result for one", async () => {
    for (const route of ["/", "/?action=reload", "/latest"]) assert.equal((await call(route, { method: "GET" })).status, 404, route);
    assert.equal((await call("/result", { headers: jsonType, body: "{}" })).status, 404);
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
