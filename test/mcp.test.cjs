const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

const serverPath = require.resolve("../mcp.cjs");
const { createServer } = require("../mcp.cjs");
const projectVersion = require("../package.json").version;

const versionKey = "io.modelcontextprotocol/protocolVersion";
const capabilitiesKey = "io.modelcontextprotocol/clientCapabilities";
const serverInfoKey = "io.modelcontextprotocol/serverInfo";
const modernMeta = { [versionKey]: "2026-07-28", [capabilitiesKey]: {} };

// Um servidor com a ponte trocada por respostas prontas: commands guarda o que chegaria ao navegador, e replies, o que
// chegaria ao cliente.
function connect({ answer = () => ({ ok: true }), readiness = { ready: true } } = {}) {
  const commands = [];
  const replies = [];
  const server = createServer({
    write: (message) => replies.push(message),
    runCommand: async ({ body, signal }) => {
      const command = JSON.parse(JSON.stringify(body));
      commands.push(command);
      return { status: 200, body: await answer(command, signal) };
    },
    runStart: async () => readiness
  });
  const send = (message) => server.receive(typeof message === "string" ? message : JSON.stringify(message));
  const request = async (method, params, id = replies.length + 1) => {
    await send({ jsonrpc: "2.0", id, method, params });
    return replies.find((reply) => reply.id === id);
  };
  const call = async (name, args) => (await request("tools/call", { name, arguments: args })).result;
  return { server, commands, replies, send, request, call };
}

const firstJson = ({ content }) => JSON.parse(content[0].text);

const initialize = (protocolVersion) => ({ protocolVersion, capabilities: {}, clientInfo: { name: "teste", version: "1" } });

test("an older client gets the version it asked for, or the newest one it can still use", async () => {
  const { request } = connect();
  for (const version of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
    assert.equal((await request("initialize", initialize(version))).result.protocolVersion, version);
  }
  assert.equal((await request("initialize", initialize("1999-01-01"))).result.protocolVersion, "2025-11-25");
});

test("the handshake says who the server is, that it has tools and how to use them", async () => {
  const { result } = await connect().request("initialize", initialize("2025-11-25"));
  assert.deepEqual(Object.keys(result).sort(), ["capabilities", "instructions", "protocolVersion", "serverInfo"]);
  assert.deepEqual([result.serverInfo.name, result.serverInfo.version, result.capabilities], ["ghostab", projectVersion, { tools: {} }]);
  assert.match(result.instructions, /tabId/);
});

test("notifications are never answered", async () => {
  const { send, replies } = connect();
  await send({ jsonrpc: "2.0", method: "notifications/initialized" });
  await send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 99 } });
  await send({ jsonrpc: "2.0", method: "tools/list" });
  assert.deepEqual(replies, []);
});

test("what is not a request is refused with the code of its problem", async () => {
  const { send, replies, request } = connect();
  await send("{quebrado");
  await send([]);
  await send({ id: 7, method: "ping" });
  await send({ jsonrpc: "2.0", id: 8 });
  await send("null");
  assert.deepEqual(replies.map(({ id, error }) => [id, error.code]), [[undefined, -32700], [undefined, -32600], [7, -32600], [8, -32600], [undefined, -32600]]);
  assert.equal((await request("resources/list", {}, 9)).error.code, -32601);
});

test("an older client can still ping and send several messages at once", async () => {
  const { send, replies, request } = connect();
  assert.deepEqual((await request("ping", undefined, 1)).result, {});
  await send([{ jsonrpc: "2.0", id: 2, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 3, method: "ping" }]);
  assert.deepEqual(replies[1].map(({ id }) => id), [2, 3]);
  await send([{ jsonrpc: "2.0", method: "notifications/initialized" }]);
  assert.equal(replies.length, 2);
});

test("a current client discovers the server without a handshake", async () => {
  const { request } = connect();
  const { result } = await request("server/discover", { _meta: modernMeta });
  assert.deepEqual([result.resultType, result.supportedVersions, result.capabilities], ["complete", ["2026-07-28"], { tools: {} }]);
  assert.match(result.instructions, /tabId/);
  assert.deepEqual([Number.isInteger(result.ttlMs), result.cacheScope], [true, "public"]);
  assert.deepEqual(result._meta[serverInfoKey], { name: "ghostab", version: projectVersion });
  assert.equal((await request("ping", { _meta: modernMeta })).error.code, -32601);
});

test("a current client learns why its version or its metadata was refused", async () => {
  const { request } = connect();
  const future = await request("tools/list", { _meta: { ...modernMeta, [versionKey]: "2099-01-01" } });
  assert.deepEqual([future.error.code, future.error.data], [-32022, { supported: ["2026-07-28"], requested: "2099-01-01" }]);
  const { [capabilitiesKey]: omitted, ...withoutCapabilities } = modernMeta;
  const incomplete = await request("tools/list", { _meta: withoutCapabilities });
  assert.equal(incomplete.error.code, -32602);
  assert.match(incomplete.error.message, /clientCapabilities/);
});

test("only a current client receives the fields that are new in its version", async () => {
  const { request } = connect();
  const older = (await request("tools/list")).result;
  const current = (await request("tools/list", { _meta: modernMeta })).result;
  assert.deepEqual(Object.keys(older), ["tools"]);
  assert.deepEqual([current.resultType, Number.isInteger(current.ttlMs), current.cacheScope], ["complete", true, "public"]);
  assert.deepEqual(current.tools, older.tools);
});

test("every tool is described so that any client can read it", async () => {
  const { tools } = (await connect().request("tools/list")).result;
  assert.equal(new Set(tools.map(({ name }) => name)).size, tools.length);
  const plainKeywords = new Set(["type", "description", "enum", "minimum", "maximum", "items", "minItems", "maxItems", "properties", "required", "additionalProperties"]);
  const check = (schema, place) => {
    for (const keyword of Object.keys(schema)) assert.ok(plainKeywords.has(keyword), place + ": nem todo cliente entende " + keyword);
    for (const [name, property] of Object.entries(schema.properties || {})) {
      assert.ok(property.description, place + "." + name + " sem descrição");
      check(property, place + "." + name);
    }
    if (schema.items) check(schema.items, place + "[]");
    assert.deepEqual((schema.required || []).filter((name) => !schema.properties[name]), [], place);
  };
  for (const { name, title, description, inputSchema, annotations } of tools) {
    assert.match(name, /^[a-z][a-z_]*$/);
    assert.ok(title && description, name);
    assert.deepEqual([inputSchema.type, inputSchema.additionalProperties, typeof annotations.readOnlyHint], ["object", false, "boolean"], name);
    check(inputSchema, name);
  }
});

test("only what never changes the page or the disk is announced as read-only", async () => {
  const { tools } = (await connect().request("tools/list")).result;
  const readers = tools.filter(({ annotations }) => annotations.readOnlyHint).map(({ name }) => name);
  assert.deepEqual(readers, ["status", "tabs", "tree", "find", "text", "toasts", "wait", "screenshot", "console", "network"]);
});

test("each tool becomes the command the extension knows", async () => {
  const cases = [
    ["open", { url: "http://localhost:3000", group: "checkout" }, { action: "open", url: "http://localhost:3000", groupName: "Ghostab · checkout", waitForLoad: true }],
    ["navigate", { tabId: 7, url: "http://localhost:3000/b" }, { action: "navigate", tabId: 7, url: "http://localhost:3000/b", waitForLoad: true }],
    ["navigate", { tabId: 7, url: "back" }, { action: "back", tabId: 7 }],
    ["navigate", { tabId: 7, url: "forward" }, { action: "forward", tabId: 7 }],
    ["close", { tabId: 7 }, { action: "close", tabId: 7 }],
    ["tree", { tabId: 7 }, { action: "tree", tabId: 7, filter: "interactive" }],
    ["tree", { tabId: 7, filter: "all", ref: "ref_2" }, { action: "tree", tabId: 7, filter: "all", ref: "ref_2" }],
    ["find", { tabId: 7, query: "salvar", limit: 3 }, { action: "find", tabId: 7, query: "salvar", limit: 3 }],
    ["text", { tabId: 7, maxText: 500 }, { action: "text", tabId: 7, maxText: 500 }],
    ["toasts", { tabId: 7 }, { action: "toasts", tabId: 7 }],
    ["click", { tabId: 7, ref: "ref_3", clickCount: 2 }, { action: "click", tabId: 7, ref: "ref_3", clickCount: 2 }],
    ["click", { tabId: 7, x: 0, y: 12.5, button: "right" }, { action: "click", tabId: 7, x: 0, y: 12.5, button: "right" }],
    ["hover", { tabId: 7, text: "Menu" }, { action: "hover", tabId: 7, text: "Menu" }],
    ["drag", { tabId: 7, origin: { ref: "ref_1" }, destination: { x: 1, y: 2 } }, { action: "drag", tabId: 7, origin: { ref: "ref_1" }, destination: { x: 1, y: 2 } }],
    ["fill", { tabId: 7, placeholder: "Nome", value: "" }, { action: "fill", tabId: 7, placeholder: "Nome", value: "" }],
    ["type", { tabId: 7, text: "oi" }, { action: "type", tabId: 7, text: "oi" }],
    ["key", { tabId: 7, key: "ctrl+a", repeat: 2 }, { action: "key", tabId: 7, key: "ctrl+a", repeat: 2 }],
    ["select", { tabId: 7, field: "Estado", option: "Bahia" }, { action: "select", tabId: 7, field: "Estado", option: "Bahia" }],
    ["select", { tabId: 7, ref: "ref_3", option: "Bahia" }, { action: "select", tabId: 7, ref: "ref_3", option: "Bahia" }],
    ["scroll", { tabId: 7, direction: "down", amount: 5 }, { action: "scroll", tabId: 7, direction: "down", amount: 5 }],
    ["scroll", { tabId: 7, direction: "down", x: 10, y: 20 }, { action: "scroll", tabId: 7, direction: "down", pointX: 10, pointY: 20 }],
    ["scroll", { tabId: 7, ref: "ref_9" }, { action: "scroll", tabId: 7, ref: "ref_9" }],
    ["wait", { tabId: 7, text: "Pronto", timeoutMs: 9000 }, { action: "wait", tabId: 7, text: "Pronto", timeoutMs: 9000 }],
    ["wait", { tabId: 7, text: "Pronto", network: false }, { action: "wait", tabId: 7, text: "Pronto" }],
    ["wait", { tabId: 7 }, { action: "wait", tabId: 7 }],
    ["wait", { tabId: 7, network: true }, { action: "wait-for-network", tabId: 7 }],
    ["record", { tabId: 7, mode: "start" }, { action: "record-start", tabId: 7 }],
    ["console", { tabId: 7, pattern: "erro" }, { action: "console", tabId: 7, pattern: "erro", limit: 100 }],
    ["network", { tabId: 7, filter: "/api", limit: 5 }, { action: "network", tabId: 7, filter: "/api", limit: 5 }],
    ["network", { tabId: 7 }, { action: "network", tabId: 7, limit: 100 }],
    ["network", { tabId: 7, requestId: "9.1" }, { action: "response-body", tabId: 7, requestId: "9.1" }],
    ["js", { tabId: 7, code: "1 + 1" }, { action: "js", tabId: 7, code: "1 + 1" }]
  ];
  for (const [name, args, expected] of cases) {
    const { call, commands } = connect();
    const result = await call(name, args);
    assert.deepEqual([commands, Boolean(result.isError)], [[expected], false], name + " " + JSON.stringify(args));
  }
});

test("wrong arguments are explained and never reach the browser", async () => {
  const { call, commands } = connect();
  const cases = [
    ["click", { ref: "ref_1" }, "tabId"],
    ["click", { tabId: "7", ref: "ref_1" }, "tabId"],
    ["click", { tabId: 7.5, ref: "ref_1" }, "tabId"],
    ["click", { tabId: 7, ref: "ref_1", button: "middle" }, "button"],
    ["click", { tabId: 7, ref: "ref_1", clickCount: 9 }, "clickCount"],
    ["click", { tabId: 7, ref: "ref_1", clique: true }, "clique"],
    ["click", { tabId: 7 }, "ref"],
    ["click", { tabId: 7, x: 10 }, "y"],
    ["hover", { tabId: 7 }, "ref"],
    ["fill", { tabId: 7, ref: "ref_1" }, "value"],
    ["fill", { tabId: 7, value: "Ana" }, "placeholder"],
    ["drag", { tabId: 7, origin: { ref: "ref_1" }, destination: {} }, "destination"],
    ["drag", { tabId: 7, origin: { ref: "ref_1" }, destination: { ref: 2 } }, "destination.ref"],
    ["select", { tabId: 7, option: "Bahia" }, "field"],
    ["scroll", { tabId: 7, amount: 3 }, "direction"],
    ["scroll", { tabId: 7, direction: "down", x: 10 }, "y"],
    ["wait", { tabId: 7, text: "Pronto", ms: 300 }, "timeoutMs"],
    ["wait", { tabId: 7, selector: "#ok", network: true }, "network"],
    ["wait", { tabId: 7, network: true, ms: 300 }, "ms"],
    ["upload", { tabId: 7, files: [] }, "files"],
    ["upload", { tabId: 7, files: [5] }, "files[0]"],
    ["screenshot", { tabId: 7, region: [0, 0, 10] }, "region"],
    ["record", { tabId: 7, mode: "stop" }, "file"],
    ["open", {}, "url"],
    ["open", { url: "http://localhost:3000", focus: true }, "focus"]
  ];
  for (const [name, args, field] of cases) {
    const result = await call(name, args);
    const { error, problems } = firstJson(result);
    assert.deepEqual([result.isError, error], [true, "invalid-arguments"], name + " " + JSON.stringify(args));
    assert.ok(problems.some((problem) => problem.includes(field)), field + " não aparece em " + JSON.stringify(problems));
  }
  assert.deepEqual(commands, []);
});

test("a call that no tool can take is refused by the protocol", async () => {
  const { request, commands } = connect();
  const codes = [];
  for (const params of [undefined, { name: "nada" }, { name: "toString" }, { name: "click", arguments: [7] }, { name: "click", arguments: "7" }]) {
    codes.push((await request("tools/call", params)).error.code);
  }
  assert.deepEqual([codes, commands], [[-32602, -32602, -32602, -32602, -32602], []]);
});

test("a tool without required arguments may be called without any", async () => {
  const { request } = connect({ readiness: { ready: true, version: "1.2.0" } });
  assert.equal(firstJson((await request("tools/call", { name: "status" })).result).ready, true);
});

// Os primeiros bytes de um PNG bastam para dizer o tamanho dele.
const pngOf = (width, height) => {
  const header = Buffer.from("89504e470d0a1a0a0000000d49484452" + "0".repeat(16), "hex");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header.toString("base64");
};

test("a screenshot arrives as an image, not as text", async () => {
  const { call, commands } = connect({ answer: () => ({ ok: true, tabId: 7, innerWidth: 1440, innerHeight: 900, format: "jpeg", width: 1440, height: 900, imageBase64: "/9j/abc" }) });
  const { content, isError } = await call("screenshot", { tabId: 7 });
  assert.deepEqual(commands, [{ action: "screenshot", tabId: 7, format: "jpeg", maxSide: 2000 }]);
  assert.deepEqual([content[1], content.length, isError], [{ type: "image", data: "/9j/abc", mimeType: "image/jpeg" }, 2, undefined]);
  assert.equal(content[0].text.includes("/9j/"), false);
  assert.equal(JSON.parse(content[0].text).cssPerPixel, undefined);
});

test("every image says its size and how to turn a point of it into one of the page", async () => {
  const shot = async (reply, args) => {
    const answer = () => ({ ok: true, innerWidth: 1000, format: "png", ...reply });
    const { width, height, cssPerPixel } = firstJson(await connect({ answer }).call("screenshot", { tabId: 7, ...args }));
    return [width, height, cssPerPixel];
  };
  const whole = { width: 320, height: 2000, cssPerPixel: 4, imageBase64: pngOf(320, 2000) };
  const part = { width: 800, height: 400, cssPerPixel: 0.5, imageBase64: pngOf(800, 400) };
  const untouched = { resize: "unavailable", cssPerPixel: 0.5, imageBase64: pngOf(2560, 1440) };
  assert.deepEqual(await shot(whole, { fullPage: true }), [320, 2000, 4]);
  assert.deepEqual(await shot(part, { region: [0, 0, 400, 200] }), [800, 400, 0.5]);
  assert.deepEqual(await shot(untouched), [2560, 1440, 0.5]);
});

test("an image too large for the conversation is left out and explained", async () => {
  const tooTall = { resize: "unavailable", imageBase64: pngOf(2880, 16000) };
  const tooHeavy = { format: "png", width: 2000, height: 2000, imageBase64: pngOf(2000, 2000) + "A".repeat(5e6) };
  for (const image of [tooTall, tooHeavy]) {
    const result = await connect({ answer: () => ({ ok: true, innerWidth: 1440, ...image }) }).call("screenshot", { tabId: 7, fullPage: true });
    const { ok, error, hint } = firstJson(result);
    assert.deepEqual([result.isError, result.content.length, ok, error], [true, 1, undefined, "image-too-large"]);
    assert.match(hint, /scale/);
  }
});

test("saving a screenshot brings no image to the conversation", async () => {
  const { call, commands } = connect({ answer: ({ file }) => ({ ok: true, file, bytes: 10 }) });
  const { content } = await call("save_screenshot", { tabId: 7, file: "/tmp/tela.png", fullPage: true });
  assert.deepEqual([commands, content.length], [[{ action: "screenshot", tabId: 7, file: "/tmp/tela.png", fullPage: true }], 1]);
});

test("a long text comes on its own, without escapes", async () => {
  const cases = [
    ["tree", { tabId: 7 }, { tabId: 7, lines: 2, tree: 'button "Salvar" [ref_1]\nlink "Voltar" [ref_2]' }, "tree"],
    ["text", { tabId: 7 }, { tabId: 7, title: "Página", text: 'linha 1\n"linha 2"' }, "text"],
    ["network", { tabId: 7, requestId: "9.1" }, { tabId: 7, requestId: "9.1", body: '{"ok":true}' }, "body"]
  ];
  for (const [name, args, reply, field] of cases) {
    const { content } = await connect({ answer: () => reply }).call(name, args);
    const { [field]: long, ...rest } = reply;
    assert.deepEqual([JSON.parse(content[0].text), content[1]], [rest, { type: "text", text: long }], name);
  }
});

test("an error comes with what to do about it", async () => {
  const failing = async (reply) => {
    const result = await connect({ answer: () => reply }).call("click", { tabId: 7, ref: "ref_1" });
    return { isError: result.isError, ...firstJson(result) };
  };
  const obscured = await failing({ error: "element-obscured", obscuredBy: "div.modal" });
  assert.deepEqual([obscured.isError, obscured.obscuredBy, /Escape/.test(obscured.hint)], [true, "div.modal", true]);
  assert.equal((await failing({ error: "invalid-value", hint: "use true ou false" })).hint, "use true ou false");
  assert.deepEqual(await failing({ error: "extension-disconnected", ready: false, fix: "abra o Chrome" }), { isError: true, error: "extension-disconnected", ready: false, fix: "abra o Chrome" });
  assert.equal((await failing({ error: "nunca-visto" })).hint, undefined);
});

test("a bridge that fails is explained instead of ending the conversation", async () => {
  const unreachable = Object.assign(new Error("bridge-unreachable"), { code: "bridge-unreachable", details: { error: "bridge-unreachable", fix: "rode fora do sandbox" } });
  const outcomes = [[() => { throw unreachable; }, "bridge-unreachable"], [() => { throw Object.assign(new Error("caiu"), { code: "ECONNRESET" }); }, "ECONNRESET"], [() => null, "bridge-refused"]];
  for (const [answer, error] of outcomes) {
    const result = await connect({ answer }).call("text", { tabId: 7 });
    assert.deepEqual([result.isError, firstJson(result).error], [true, error]);
  }
});

test("status says whether the browser can be used", async () => {
  const ready = await connect({ readiness: { ready: true, version: "1.2.0", settings: { protectedHosts: "x.com" }, guide: "/CLI.md", nextStep: "Rode: node cli.cjs open" } }).call("status");
  assert.deepEqual([firstJson(ready), ready.isError], [{ ready: true, version: "1.2.0", settings: { protectedHosts: "x.com" } }, undefined]);
  const notReady = await connect({ readiness: { ready: false, error: "extension-disconnected", fix: "abra o Chrome" } }).call("status");
  assert.deepEqual([notReady.isError, firstJson(notReady).fix], [true, "abra o Chrome"]);
});

test("tabs shows the person's other tabs only when asked", async () => {
  const tab = (tabId, extra) => ({ tabId, windowId: 1, title: "t" + tabId, url: "http://localhost/" + tabId, active: false, groupId: 2, groupTitle: "", inTestGroup: false, createdByBridge: false, cdpAttached: false, ...extra });
  const answer = () => ({ tabs: [tab(1), tab(2, { inTestGroup: true, groupTitle: "Ghostab" }), tab(3, { createdByBridge: true })] });
  const idsOf = async (args) => firstJson(await connect({ answer }).call("tabs", args)).tabs.map(({ tabId }) => tabId);
  assert.deepEqual([await idsOf({}), await idsOf({ all: true })], [[2, 3], [1, 2, 3]]);
});

test("arguments the model left as null count as missing", async () => {
  const { call, commands } = connect();
  await call("click", { tabId: 7, ref: "ref_1", text: null, index: null });
  await call("drag", { tabId: 7, origin: { ref: "ref_1", x: null, y: null }, destination: { x: 1, y: 2, ref: null } });
  assert.deepEqual(commands, [{ action: "click", tabId: 7, ref: "ref_1" }, { action: "drag", tabId: 7, origin: { ref: "ref_1" }, destination: { x: 1, y: 2 } }]);
  assert.equal(firstJson(await call("click", { tabId: null, ref: "ref_1" })).error, "invalid-arguments");
});

test("a batch runs the same tools, each with its own arguments", async () => {
  const { call, commands } = connect({ answer: ({ steps }) => ({ ok: true, tabId: 7, results: steps.map(() => ({ ok: true })) }) });
  const steps = [
    { action: "open", url: "http://localhost:3000", group: "x" },
    { action: "wait", network: true },
    { action: "fill", ref: "ref_1", value: "Ana" },
    { action: "navigate", url: "back" },
    { action: "scroll", direction: "down", tabId: 9 },
    { action: "screenshot" }
  ];
  const { results } = firstJson(await call("batch", { steps, continueOnError: true, onDialog: "accept", timeoutMs: 60000 }));
  assert.deepEqual(commands, [{
    action: "batch",
    steps: [
      { action: "open", url: "http://localhost:3000", groupName: "Ghostab · x", waitForLoad: true },
      { action: "wait-for-network" },
      { action: "fill", ref: "ref_1", value: "Ana" },
      { action: "back" },
      { action: "scroll", direction: "down", tabId: 9 },
      { action: "screenshot", format: "jpeg", maxSide: 2000 }
    ],
    continueOnError: true,
    onDialog: "accept",
    timeoutMs: 60000
  }]);
  assert.deepEqual(results.map(({ action }) => action), steps.map(({ action }) => action));
});

test("a batch takes its tab from the first step when it has none", async () => {
  const { call, commands } = connect({ answer: () => ({ ok: true, tabId: 9, results: [] }) });
  await call("batch", { steps: [{ action: "click", ref: "ref_1", tabId: 9 }, { action: "toasts" }] });
  await call("batch", { steps: [{ action: "open", url: "http://localhost" }, { action: "toasts" }] });
  assert.deepEqual(commands.map(({ tabId }) => tabId), [9, undefined]);
});

test("a batch with a wrong step runs none of them", async () => {
  const { call, commands } = connect();
  const cases = [
    [{ tabId: 7, steps: [] }, "steps"],
    [{ tabId: 7, steps: [{ action: "click", ref: "ref_1" }, { action: "fill", ref: "ref_1" }] }, "steps[1].value"],
    [{ tabId: 7, steps: [{ action: "click" }] }, "steps[0]"],
    [{ tabId: 7, steps: [{ action: "batch", steps: [] }] }, "steps[0].action"],
    [{ tabId: 7, steps: [{ action: "tabs", all: true }] }, "steps[0].action"],
    [{ steps: [{ action: "click", ref: "ref_1" }] }, "tabId"],
    [{ tabId: 7, steps: [{ action: "open", url: "http://localhost" }] }, "steps[0].action"],
    [{ steps: [{ action: "open", url: "http://localhost" }, { action: "open", url: "http://localhost/b" }] }, "steps[1].action"]
  ];
  for (const [args, place] of cases) {
    const { error, problems } = firstJson(await call("batch", args));
    assert.equal(error, "invalid-arguments");
    assert.ok(problems.some((problem) => problem.includes(place)), place + " não aparece em " + JSON.stringify(problems));
  }
  assert.deepEqual(commands, []);
});

test("a batch brings its images and tells which step each one is from", async () => {
  const shot = (name) => ({ ok: true, innerWidth: 1000, format: "jpeg", width: 1000, height: 800, imageBase64: name });
  const { call } = connect({ answer: () => ({
    error: "step 3 (click): element-not-found", tabId: 7, executed: 3, total: 4,
    results: [shot("primeira"), shot("segunda"), { action: "click", error: "element-not-found" }]
  }) });
  const { content, isError } = await call("batch", { tabId: 7, steps: [{ action: "screenshot" }, { action: "screenshot" }, { action: "click", text: "Ok" }, { action: "toasts" }] });
  assert.deepEqual([isError, content.slice(1).map(({ data }) => data)], [true, ["primeira", "segunda"]]);
  const { results } = JSON.parse(content[0].text);
  assert.deepEqual(results.map(({ image }) => image), [1, 2, undefined]);
  assert.match(results[2].hint, /find/);
});

test("a cancelled call stops the command and gets no answer", async () => {
  const signals = [];
  const { send, replies } = connect({ answer: (command, signal) => new Promise((resolve, reject) => {
    signals.push(signal);
    signal.addEventListener("abort", () => reject(signal.reason));
  }) });
  const calls = ["a", "b"].map((id) => send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "text", arguments: { tabId: 7 } } }));
  await send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "a" } });
  await calls[0];
  assert.deepEqual([signals.map(({ aborted }) => aborted), replies], [[true, false], []]);
});

test("closing the conversation stops every command under way", async () => {
  const signals = [];
  const { server, send, replies } = connect({ answer: (command, signal) => new Promise((resolve, reject) => {
    signals.push(signal);
    signal.addEventListener("abort", () => reject(signal.reason));
  }) });
  const calls = [1, 2].map((id) => send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "text", arguments: { tabId: 7 } } }));
  server.close();
  await Promise.all(calls);
  assert.deepEqual([signals.map(({ aborted }) => aborted), replies], [[true, true], []]);
});

// O servidor de verdade, sem nenhuma chamada que chegue à ponte: a porta dela pode estar em uso.
test("the server speaks one JSON message per line and leaves when the input ends", () => {
  const wrongCall = (id, text) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "click", arguments: { text } } });
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: initialize("2025-11-25") },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    wrongCall(2, "separador \u2028 no meio do texto"),
    wrongCall(3, "á".repeat(200000)),
    { jsonrpc: "2.0", id: 4, method: "tools/list" }
  ];
  const input = messages.map((message) => JSON.stringify(message) + "\n").join("") + "\r\n";
  const { status, stdout, stderr } = spawnSync(process.execPath, [serverPath], { input, encoding: "utf8", timeout: 10000, maxBuffer: 1e7 });
  const lines = stdout.split("\n");
  assert.deepEqual([status, stderr, lines.pop()], [0, "", ""]);
  const replies = lines.map((line) => JSON.parse(line));
  assert.deepEqual(replies.map(({ id, result }) => [id, Boolean(result)]), [[1, true], [2, true], [3, true], [4, true]]);
});
