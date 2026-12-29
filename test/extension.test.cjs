const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const laneGraceMs = 5000;
const event = { addListener() {} };
const answer = async () => [];
// Um setImmediate só roda depois de todas as promessas já resolvidas.
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function until(isReached) {
  const deadline = Date.now() + 5000;
  while (!isReached()) {
    assert.ok(Date.now() < deadline, "não chegou ao estado esperado: " + isReached);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function load(files, exposed, globals = {}) {
  const context = vm.createContext({ console, setTimeout, clearTimeout, URL, ...globals });
  const source = files.map((file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8")).join("\n");
  vm.runInContext(source + "\nglobalThis.exposed = { " + exposed.join(", ") + " };", context);
  return context.exposed;
}

// abandoned diz se a ponte responde que ninguém mais espera o comando, e pendingDelayMs, quanto ela demora para dizer.
// A folga da fila fica curta para o teste.
function loadBackground({ bridge = null, abandoned = false, pendingDelayMs = 0, groups = [], tabs = [], getTab = async (id) => ({ id, groupId: 1 }), settings = {}, globals: extraGlobals = {} } = {}) {
  const chrome = {
    runtime: { onMessage: event, onInstalled: event, onStartup: event, getManifest: () => ({ version: "t" }) },
    tabs: { onActivated: event, onRemoved: event, onUpdated: event, query: async () => tabs, get: getTab },
    tabGroups: { onUpdated: event, query: async () => groups, get: async (id) => groups.find((group) => group.id === id) || { id, title: "Ghostab" } },
    storage: { local: { get: async (defaults) => ({ ...defaults, ...settings }), set: async () => {} } }
  };
  const quickTimeout = (run, ms) => {
    const timer = setTimeout(run, ms === laneGraceMs ? 30 : ms);
    if (ms >= 25000) timer.unref();
    return timer;
  };
  const fetch = bridge ? bridge.fetch : async (url) => {
    if (!String(url).includes("/pending")) return new Promise(() => {});
    if (pendingDelayMs) await new Promise((resolve) => { setTimeout(resolve, pendingDelayMs); });
    return { ok: true, json: async () => ({ pending: !abandoned }) };
  };
  const globals = { chrome, setTimeout: quickTimeout, importScripts() {}, setInterval() {}, AbortController, fetch, ...extraGlobals };
  return load(["actions.js", "background.js"], [
    "chrome", "buildPopupState", "onCdpChange",
    "handle", "runInTurn", "tabsUsedBy", "laneTails", "normalizeSetting", "saveSetting", "urlMatchesHostList", "summarizeCommand", "detachIdleSessions",
    "replaceHandle: (run) => { handle = run; }"
  ], globals);
}

// Uma ponte de mentira: entrega os comandos na ordem em que chegam, à busca que estiver aberta, e guarda as respostas.
function fakeBridge() {
  const answer = (body) => ({ ok: true, json: async () => body });
  const queue = [];
  const replies = {};
  let poller = null;
  const deliver = (item) => {
    const hand = poller;
    poller = null;
    hand(answer(item));
  };
  const fetch = async (url, { body } = {}) => {
    if (url.includes("/pending")) return answer({ pending: true });
    if (url.includes("/reply")) {
      const { id, response } = JSON.parse(body);
      replies[id] = response;
      return answer({ ok: true });
    }
    if (queue.length) return answer(queue.shift());
    return new Promise((resolve) => {
      poller = resolve;
      if (url.includes("wait=")) setTimeout(() => poller === resolve && deliver({ noop: true }), 5);
    });
  };
  const send = (id, command, limitMs = 2000) => {
    queue.push({ id, command, limitMs });
    if (poller) deliver(queue.shift());
  };
  return { fetch, send, queue, replies, isPolled: () => Boolean(poller) };
}

const soon = () => Date.now() + 2000;
const plain = (value) => JSON.parse(JSON.stringify(value));

const cdp = load(["cdp.js"], ["maskSecrets", "parseKey", "describeKey", "editingCommandFor"]);

// calls guarda a ordem de attach e detach, e gestures, o que foi mandado à página; holdDetach deixa a soltura pendente
// até o teste liberar.
function loadCdp({ holdDetach = false, ...globals } = {}) {
  const calls = [];
  const gestures = [];
  const typed = [];
  const releases = [];
  const chrome = {
    debugger: {
      onEvent: event, onDetach: event,
      sendCommand: async (target, method, { type, text } = {}) => {
        if (method === "Input.insertText") typed.push(text);
        if (method.startsWith("Input.") && type !== "mouseMoved") gestures.push(type || method);
        return {};
      },
      attach: async ({ tabId }) => { calls.push("attach " + tabId); },
      detach: ({ tabId }) => {
        calls.push("detach " + tabId);
        return holdDetach ? new Promise((resolve) => { releases.push(resolve); }) : Promise.resolve();
      }
    },
    tabs: { onRemoved: event }
  };
  const session = load(["cdp.js"], [
    "ensureCdp", "detachCdp", "detachAllCdp", "cdpSessions", "cdpClick", "cdpDrag", "cdpType", "cdpKeys",
    "chrome", "cdpScreencastFrame", "cdpScreenshot"
  ], { chrome, ...globals });
  return { ...session, calls, gestures, typed, releaseDetach: () => releases.forEach((release) => release()) };
}

test("maskSecrets hides whole values and keeps JSON valid", () => {
  const masked = cdp.maskSecrets(JSON.stringify({ accessToken: 'a"resto', api_key: "k1", nextPageToken: "p2", ok: "sim" }));
  assert.deepEqual(JSON.parse(masked), { accessToken: "(hidden)", api_key: "(hidden)", nextPageToken: "p2", ok: "sim" });
  const nested = cdp.maskSecrets(JSON.stringify({ body: JSON.stringify({ password: "p@ss", user: "ana" }) }));
  assert.deepEqual(JSON.parse(JSON.parse(nested).body), { password: "(hidden)", user: "ana" });
  assert.equal(cdp.maskSecrets("https://x.dev/cb?token=abc&state=1"), "https://x.dev/cb?token=(hidden)&state=1");
  assert.equal(cdp.maskSecrets("Authorization: Bearer ab.cd-ef"), "Authorization: Bearer (hidden)");
  assert.equal(cdp.maskSecrets("Bearer ab/cd+ef~gh== fim"), "Bearer (hidden) fim");
});

test("nested secrets with escaped quotes do not leak the tail", () => {
  const masked = cdp.maskSecrets(JSON.stringify({ body: JSON.stringify({ password: 'ab"resto-secreto' }) }));
  assert.doesNotMatch(masked, /resto-secreto/);
});

test("keys carry the right code, text and editing command", () => {
  const shifted = cdp.parseKey("shift+a");
  assert.equal(cdp.describeKey(shifted.name, shifted.modifiers).text, "A");
  assert.equal(cdp.describeKey("5", 0).code, "Digit5");
  // Teclado americano: shift troca o caractere, e "?" sai da tecla de "/".
  const pressed = ["shift+1", "shift+;", "shift+/", "?", "/", "é"].map((combo) => {
    const { name, modifiers } = cdp.parseKey(combo);
    const { text, code, vk } = cdp.describeKey(name, modifiers);
    return [text, code, vk].join(" ");
  });
  assert.deepEqual(pressed, ["! Digit1 49", ": Semicolon 186", "? Slash 191", "? Slash 191", "/ Slash 191", "é  0"]);
  for (const combo of ["cmd+a", "ctrl+a", "command+A"]) {
    const { name, modifiers } = cdp.parseKey(combo);
    assert.equal(cdp.editingCommandFor(name, modifiers), "selectAll");
  }
  const redo = cdp.parseKey("cmd+shift+z");
  assert.equal(cdp.editingCommandFor(redo.name, redo.modifiers), "redo");
  assert.equal(cdp.editingCommandFor("a", 0), "");
});

test("attaching waits for a detach that is still going on", async () => {
  const { ensureCdp, detachCdp, cdpSessions, calls, releaseDetach } = loadCdp({ holdDetach: true });
  await ensureCdp(1);
  const detaching = detachCdp(1);
  const attaching = ensureCdp(1);
  await settle();
  assert.deepEqual(calls, ["attach 1", "detach 1"]);
  releaseDetach();
  await Promise.all([detaching, attaching]);
  assert.deepEqual(calls, ["attach 1", "detach 1", "attach 1"]);
  assert.equal(cdpSessions.has(1), true);
});

test("no gesture is sent after the guard refuses", async () => {
  const { cdpClick, cdpDrag, cdpType, cdpKeys, gestures } = loadCdp();
  const allowing = (times) => {
    let left = times;
    return async () => {
      left -= 1;
      if (left < 0) throw new Error("page-navigated");
    };
  };
  const press = ["mousePressed", "mouseReleased"];
  const runs = [
    [(guard) => cdpClick(1, 5, 5, { clickCount: 3 }, guard), [], press],
    [(guard) => cdpDrag(1, 5, 5, 9, 9, guard), []],
    [(guard) => cdpType(1, "abc", false, guard), []],
    [(guard) => cdpType(1, "abc", true, guard), [], ["rawKeyDown", "Input.insertText", "keyUp"]],
    [(guard) => cdpKeys(1, "a", 3, 0, guard), [], ["keyDown", "keyUp"]]
  ];
  for (const [run, ...expected] of runs) {
    for (const [allowed, sent] of expected.entries()) {
      gestures.length = 0;
      await assert.rejects(run(allowing(allowed)), /page-navigated/);
      assert.deepEqual(gestures, sent);
    }
  }
});

test("typing like a person keeps a long text within the command's time", async () => {
  let now = 0;
  const pauses = [];
  const { cdpType, typed } = loadCdp({
    setTimeout: (run, ms) => { pauses.push(ms); now += ms; setImmediate(run); },
    Date: class extends Date { static now() { return now; } }
  });
  // A página também gasta tempo com cada letra.
  const slowPage = async () => { now += 40; };
  const text = "Olá, 👋 tudo bem? ".repeat(100);
  await cdpType(1, text, true, slowPage);
  assert.ok(now >= 12000 && now < 12200);
  assert.ok(typed.length > 100);
  assert.equal(typed.join(""), text);
  pauses.length = 0;
  typed.length = 0;
  await cdpType(1, "abc", true, slowPage);
  assert.deepEqual(typed, ["a", "b", "c"]);
  assert.ok(pauses.length === 3 && pauses.every((ms) => ms >= 25 && ms <= 60));
});

test("a click is not given when the target is gone once the pointer arrives", async () => {
  const { cdpClick, gestures } = loadCdp();
  const clicked = await cdpClick(1, 5, 5, {}, async () => {}, async () => false);
  assert.deepEqual([clicked.ok, gestures], [false, []]);
});

test("with protected sites, every frame answers before the focus is checked", async () => {
  const asked = [];
  const executeScript = async ({ target, args = [] }) => {
    asked.push(target.allFrames ? "every frame" : args[1]);
    return [{ result: { value: {} } }];
  };
  const { guardFocus } = load(["actions.js"], ["guardFocus"], { chrome: { scripting: { executeScript } }, protectedHostsPattern: () => "pay" });
  await guardFocus({ tabId: 1, action: "key" }, async () => {})();
  assert.deepEqual(asked, ["every frame", "focusedSite"]);
});

// Uma janela só com abas do Ghostab. A que está em stuck nunca termina de fechar, como a que pergunta se pode sair.
// debug são as funções do depurador; sem elas, a extensão age sem ele.
function loadTabs({ ids, stuck = null, capture = async (front) => front, debug = null }) {
  const state = { ids, front: ids[0], calls: [] };
  const describe = (id) => ({ id, windowId: 1, groupId: 1, active: id === state.front });
  const chrome = {
    tabs: {
      get: async (id) => describe(id),
      query: async ({ active }) => state.ids.map(describe).filter((tab) => !active || tab.active),
      update: async (id) => { state.front = id; },
      remove: async (id) => {
        state.calls.push("remove " + id);
        if (id === stuck) await new Promise(() => {});
        state.ids = state.ids.filter((other) => other !== id);
      },
      captureVisibleTab: async () => "data:image/png;base64," + (await capture(state.front))
    },
    tabGroups: { get: async () => ({ title: "Ghostab" }) },
    ...(debug ? { debugger: {} } : {})
  };
  const detachCdp = async (id) => { state.calls.push("detach " + id); };
  const quickTimeout = (run, ms) => setTimeout(run, ms >= 1000 ? 10 : ms);
  return { state, ...load(["actions.js"], ["closeTab", "captureInFront"], { chrome, setTimeout: quickTimeout, ...(debug && { detachCdp, ...debug }) }) };
}

test("closings at the same time never take the last tab of the window", async () => {
  const { closeTab, state } = loadTabs({ ids: [7, 8] });
  const answers = await Promise.all([7, 8].map((tabId) => closeTab({ tabId })));
  assert.deepEqual(state.ids, [8]);
  assert.deepEqual(plain(answers), [{ closed: true, tabId: 7 }, { error: "last-tab-in-window", tabId: 8 }]);
});

test("a tab that does not close is reported and does not hold the other closings", async () => {
  const { closeTab, state } = loadTabs({ ids: [7, 8, 9], stuck: 7 });
  const answers = await Promise.all([7, 8].map((tabId) => closeTab({ tabId })));
  assert.deepEqual(plain(answers), [{ error: "tab-not-closed", tabId: 7 }, { closed: true, tabId: 8 }]);
  assert.deepEqual(state.ids, [7, 9]);
});

// Com ele a pergunta de saída é aceita, e sem ele o Chrome desiste de esperar uma página travada.
test("closing keeps the debugger on a page that answers and takes it off a frozen one", async () => {
  const cases = [
    [async () => {}, async () => ({}), ["remove 8"]],
    [async () => {}, () => new Promise(() => {}), ["detach 8", "remove 8"]],
    [() => new Promise(() => {}), async () => ({}), ["detach 8", "remove 8"]]
  ];
  for (const [ensureCdp, sendCdp, expected] of cases) {
    const { closeTab, state } = loadTabs({ ids: [7, 8], debug: { ensureCdp, sendCdp } });
    assert.equal((await closeTab({ tabId: 8 })).closed, true);
    assert.deepEqual(state.calls, expected);
  }
});

test("GIF rectangles restore changed pixels and keep repeated frames on the timeline", () => {
  const { changedRegion, frameDelaysCs } = load(["recorder.js"], ["changedRegion", "frameDelaysCs"]);
  const first = new Uint8Array(20).fill(3);
  const second = first.slice();
  second[7] = 0;
  second[19] = 255;
  const frames = [first, second, second, second.slice(), first];
  const canvas = new Uint8Array(first.length);
  const rectangles = frames.map((indices, index) => {
    const region = changedRegion(indices, frames[index - 1], 5, 4);
    const { left, top, width, height } = region;
    for (let y = 0; y < height; y++) {
      canvas.set(region.indices.subarray(y * width, (y + 1) * width), (top + y) * 5 + left);
    }
    assert.deepEqual(canvas, indices);
    return [left, top, width, height];
  });
  assert.deepEqual(rectangles, [[0, 0, 5, 4], [2, 1, 3, 3], [0, 0, 1, 1], [0, 0, 1, 1], [2, 1, 3, 3]]);
  const times = [0, 50, 760, 1800, 5100].map((at) => ({ at }));
  assert.deepEqual(plain(frameDelaysCs(times)), [50, 71, 104, 200, 250]);
});

test("duplicate GIF frames keep their palette weight without repeated decoding", async () => {
  const { buildAdaptivePalette } = load(["recorder.js"], ["buildAdaptivePalette"]);
  const reads = [];
  const frames = [16, 80, 22, 22, 80, 22].map((data) => ({ data }));
  const { palette, colorCount } = await buildAdaptivePalette(frames, async (data) => {
    reads.push(data);
    return new Uint8Array([data, 12, 15, 255]);
  });
  assert.deepEqual(reads, [16, 80, 22]);
  assert.equal(colorCount, 2);
  assert.deepEqual(Array.from(palette.subarray(0, 6)), [21, 12, 15, 80, 12, 15]);
});

test("only stable screenshots with an idle network can use the first frame", async () => {
  const { chrome, ensureCdp, cdpScreencastFrame } = loadCdp();
  const session = await ensureCdp(7);
  chrome.debugger.sendCommand = async (target, method) => {
    if (method !== "Page.startScreencast") return;
    const deliver = session.onFrame;
    deliver({ data: "first" });
    setImmediate(() => {
      if (session.onFrame === deliver) deliver({ data: "updated" });
    });
  };
  const capture = (stable) => cdpScreencastFrame(7, null, { stable });
  session.lastNetworkActivity = 0;
  assert.equal(await capture(true), "first");
  assert.equal(await capture(false), "updated");
  session.inFlight.set("pending", "page");
  assert.equal(await capture(true), "updated");
  session.inFlight.clear();
  session.lastNetworkActivity = Date.now();
  assert.equal(await capture(true), "updated");
  assert.equal(session.onFrame, null);
});

test("only settled PNGs use the shorter paint path before compaction", async () => {
  let frames = 0;
  const document = {
    images: [], readyState: "complete", fonts: { status: "loaded" },
    getAnimations: () => [], querySelector: () => null, querySelectorAll: () => []
  };
  const executeScript = async ({ func, args }) => [{ result: await func(...args) }];
  const { waitForPaint } = load(["actions.js"], ["waitForPaint"], {
    document, chrome: { scripting: { executeScript } },
    requestAnimationFrame: (run) => { frames++; setImmediate(run); },
    MutationObserver: class { observe() {} disconnect() {} }
  });
  const check = async (viewport, eligible, expectedFrames, compact) => {
    frames = 0;
    const result = await waitForPaint(1, viewport, eligible);
    assert.equal(frames, expectedFrames);
    assert.equal(Boolean(result?.compact), compact);
  };
  await check(false, true, 0, true);
  await check(true, true, 1, true);
  await check(true, false, 2, false);
  await check(false, false, 2, false);
  document.fonts.status = "loading";
  await check(false, true, 2, false);
  document.fonts.status = "loaded";
  document.getAnimations = () => [{ playState: "running" }];
  await check(true, true, 2, false);
  document.getAnimations = () => [];
  document.querySelector = () => ({ tagName: "CANVAS" });
  await check(false, true, 2, false);
});

test("only standalone full page screenshots request fast compression", async () => {
  const { screenshotOptions, runBatch, replaceHandle } = load(["actions.js"], [
    "screenshotOptions", "runBatch",
    "replaceHandle: (run) => { handle = run; }"
  ]);
  replaceHandle(async (command, context) => screenshotOptions({ ...command, context }));
  const step = { action: "screenshot", fullPage: true };
  assert.equal(screenshotOptions(step).optimizeForSpeed, true);
  assert.equal(screenshotOptions({ action: "screenshot" }).optimizeForSpeed, false);
  const batch = await runBatch({ steps: [step, step] });
  assert.deepEqual(plain(batch.results.map((result) => result.optimizeForSpeed)), [false, false]);
});

test("fast full page PNGs preserve the zoomed clip and fall back before the bridge limit", async () => {
  const { chrome, cdpScreenshot } = loadCdp({ setTimeout: (fn, ms) => setTimeout(fn, ms).unref() });
  const captures = [];
  let data = "fast";
  chrome.tabs.getZoom = async () => 1.25;
  chrome.debugger.sendCommand = async (target, method, params) => {
    if (method === "Page.getLayoutMetrics") return { cssContentSize: { x: 0, y: 0, width: 1200, height: 2400 } };
    if (method !== "Page.captureScreenshot") return {};
    captures.push(plain(params));
    return { data: params.optimizeForSpeed ? data : "compact" };
  };
  const capture = () => cdpScreenshot(7, true, { nativeResolution: true, optimizeForSpeed: true });
  const params = { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1500, height: 3000, scale: 1 } };
  assert.equal((await capture()).imageBase64, "fast");
  assert.deepEqual(captures, [{ ...params, optimizeForSpeed: true }]);
  data = "A".repeat(25 * 1024 * 1024);
  assert.equal((await capture()).imageBase64, "compact");
  assert.deepEqual(captures.slice(1), [{ ...params, optimizeForSpeed: true }, params]);
});

test("without the debugger, each screenshot shows its own tab and gives the front back", async () => {
  const { captureInFront, state } = loadTabs({ ids: [7, 8, 9] });
  const shots = await Promise.all([8, 9].map((id) => captureInFront({ id, windowId: 1 })));
  assert.deepEqual([shots, state.front], [["8", "9"], 7]);
  const failing = loadTabs({ ids: [7, 8], capture: async () => { throw new Error("quota"); } });
  await assert.rejects(failing.captureInFront({ id: 8, windowId: 1 }), /quota/);
  assert.equal(failing.state.front, 7);
});

test("detach-all leaves the tabs in use alone and lists them", async () => {
  const { ensureCdp, detachAllCdp, cdpSessions } = loadCdp();
  await Promise.all([ensureCdp(1), ensureCdp(2)]);
  assert.deepEqual(plain(await detachAllCdp((tabId) => tabId === 2)), { ok: true, detachedCount: 1, total: 2, busyTabs: [2] });
  assert.deepEqual(Array.from(cdpSessions.keys()), [2]);
  assert.deepEqual(plain(await detachAllCdp()), { ok: true, detachedCount: 1, total: 1 });
});

// A aba diz que há outra página a caminho pelas próximas pendingReads leituras; o relógio anda stepMs a cada consulta.
function loadLeavingTab({ pendingReads, stepMs = 1 }) {
  const tab = { id: 7, groupId: 1, url: "https://app.dev/lista" };
  const state = { reads: 0, now: 0 };
  const get = async () => {
    state.reads += 1;
    return state.reads <= pendingReads ? { ...tab, pendingUrl: "https://pay.dev/fim" } : { ...tab, url: "https://pay.dev/fim" };
  };
  const { handle } = loadBackground({ getTab: get, settings: { protectedHosts: "pay.dev" }, globals: {
    setTimeout: (run) => setImmediate(run),
    Date: class extends Date { static now() { state.now += stepMs; return state.now; } }
  } });
  return { state, run: async (action) => { await settle(); return handle({ action, tabId: 7 }); } };
}

test("a command waits for the page on its way and is checked against it", async () => {
  const { run, state } = loadLeavingTab({ pendingReads: 5 });
  assert.equal((await run("click")).error, "host-protected");
  assert.equal(state.reads, 6);
});

test("an address that never arrives is waited for only once", async () => {
  const { run, state } = loadLeavingTab({ pendingReads: Infinity, stepMs: 1000 });
  await run("text");
  const firstReads = state.reads;
  await run("text");
  assert.ok(firstReads > 5, String(firstReads));
  assert.ok(state.reads - firstReads < 5, String(state.reads - firstReads));
});

test("one command at a time per tab, tabs in parallel", async () => {
  const background = loadBackground();
  const order = [];
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  background.replaceHandle(async ({ name }) => {
    if (name === "aba1-a") await blocked;
    order.push(name);
    if (name === "aba1-a") throw new Error("falhou");
    return { ok: true };
  });
  const run = (name, tabId) => background.runInTurn({ id: 1, command: { action: "click", tabId, name } }, soon());
  const first = run("aba1-a", 1);
  const second = run("aba1-b", 1);
  await run("aba2", 2);
  release();
  await assert.rejects(first, /falhou/);
  await second;
  assert.deepEqual(order, ["aba2", "aba1-a", "aba1-b"]);
  assert.equal(background.laneTails.size, 0);
});

test("a command takes the lane of every tab it touches and none when it only opens one", async () => {
  const { tabsUsedBy } = loadBackground();
  assert.deepEqual(plain(await tabsUsedBy({ action: "click", tabId: 9 })), [9]);
  assert.deepEqual(plain(await tabsUsedBy({ action: "ping" })), []);
  assert.deepEqual(plain(await tabsUsedBy({ action: "open", url: "http://a" })), []);
  const batch = { action: "batch", steps: [{ action: "ping" }, { action: "click", tabId: 3 }, { action: "key", tabId: 5 }] };
  assert.deepEqual(plain(await tabsUsedBy(batch)), [3, 5]);
});

test("a command without a tab stays with the one that was active when it arrived", async () => {
  const tabs = [{ id: 4, active: true }, { id: 5, active: false }];
  const { tabsUsedBy } = loadBackground({ groups: [{ id: 1, title: "GHOSTAB" }], tabs });
  const command = { action: "click", text: "Salvar" };
  assert.deepEqual([plain(await tabsUsedBy(command)), command.tabId], [[4], 4]);
  tabs.reverse().forEach((tab) => { tab.active = !tab.active; });
  assert.deepEqual(plain(await tabsUsedBy(command)), [4]);
});

test("an invalid tab id is refused instead of meaning the active tab", async () => {
  const { handle } = loadBackground({ groups: [{ id: 1, title: "GHOSTAB" }], tabs: [{ id: 4, active: true }] });
  for (const tabId of ["abc", "", 0, -1, 1.5]) {
    assert.equal((await handle({ action: "click", text: "Salvar", tabId })).error, "invalid-tab-id", String(tabId));
  }
});

test("streamed commands survive split UTF-8 characters and shared chunks", async () => {
  const bridge = fakeBridge();
  const bytes = Buffer.from([1, 2, 3].map((id) => JSON.stringify({ id, command: { action: "ping", text: "Café " + id } }) + "\n").join(""));
  const split = bytes.indexOf("é") + 1;
  let requests = 0;
  const fetch = async (url, options) => {
    if (url.includes("/poll") && ++requests === 1) {
      assert.ok(url.includes("stream=1"));
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, split));
          controller.enqueue(bytes.subarray(split));
          controller.close();
        }
      }), { headers: { "content-type": "application/x-ndjson" } });
    }
    return bridge.fetch(url, options);
  };
  const background = loadBackground({ bridge, globals: { fetch, TextDecoderStream } });
  background.replaceHandle(async ({ text }) => ({ text }));
  await until(() => bridge.replies[3] && bridge.isPolled());
  assert.deepEqual([1, 2, 3].map((id) => bridge.replies[id].text), ["Café 1", "Café 2", "Café 3"]);
  bridge.send(4, { action: "ping", text: "legacy" });
  await until(() => bridge.replies[4]);
  assert.equal(bridge.replies[4].text, "legacy");
});

// A aba 7 é do Ghostab, a 8 está num grupo do usuário e a 9, solta. O navigate mostra em que aba o comando agiu.
function loadMixedTabs() {
  const visited = [];
  const groupOf = { 7: 1, 8: 2, 9: -1 };
  const background = loadBackground({
    groups: [{ id: 1, title: "Ghostab · teste" }, { id: 2, title: "Pessoal" }],
    getTab: async (id) => ({ id, windowId: 1, groupId: groupOf[id], url: "https://app.dev/", status: "complete" })
  });
  background.chrome.tabs.update = async (id) => { visited.push(id); };
  const navigate = (more) => background.handle({ action: "navigate", url: "https://app.dev/", waitForLoad: false, ...more });
  return { ...background, visited, navigate };
}

test("a tab outside the Ghostab groups is refused unless the command asks for it", async () => {
  const { handle, navigate, visited } = loadMixedTabs();
  for (const tabId of [8, 9]) {
    assert.equal((await navigate({ tabId })).error, "tab-outside-group", String(tabId));
    assert.equal((await handle({ action: "open", url: "https://app.dev/", tabId })).error, "tab-outside-group", String(tabId));
    assert.equal((await handle({ action: "front", tabId })).error, "tab-outside-group", String(tabId));
  }
  assert.deepEqual(visited, []);
  assert.equal((await navigate({ tabId: 7 })).error, undefined);
  assert.equal((await navigate({ tabId: 9, anyTab: true })).error, undefined);
  assert.deepEqual(visited, [7, 9]);
});

test("naming a group of the user does not reach its tabs", async () => {
  const { chrome, navigate, visited } = loadMixedTabs();
  chrome.tabGroups.query = async () => [{ id: 2, title: "Pessoal" }];
  chrome.tabs.query = async () => [{ id: 8, groupId: 2, active: true }];
  assert.equal((await navigate({ groupName: "Pessoal" })).error, "tab-outside-group");
  assert.deepEqual(visited, []);
});

test("a batch lets its steps out of the group only when it says so", async () => {
  const { handle, visited } = loadMixedTabs();
  const steps = [{ action: "navigate", url: "https://app.dev/", waitForLoad: false }];
  assert.equal((await handle({ action: "batch", tabId: 9, steps })).results[0].error, "tab-outside-group");
  assert.equal((await handle({ action: "batch", tabId: 9, anyTab: true, steps })).ok, true);
  assert.deepEqual(visited, [9]);
});

test("a field is not erased when the value is missing", async () => {
  const { handle } = loadBackground();
  for (const command of [{ action: "fill", placeholder: "Nome" }, { action: "form-input", ref: "ref_1" }]) {
    assert.equal((await handle({ ...command, tabId: 7 })).error, "value-required", command.action);
  }
});

test("reload waits for what has arrived, lets other tabs work and leaves nothing on its way", async () => {
  const bridge = fakeBridge();
  const background = loadBackground({ bridge });
  const order = [];
  let finishClick;
  let isPolledOnReload;
  background.replaceHandle(async ({ action }) => {
    if (action === "click") await new Promise((resolve) => { finishClick = resolve; });
    if (action === "reload") isPolledOnReload = bridge.isPolled();
    order.push(action);
    return { ok: true };
  });
  await settle();
  bridge.send(1, { action: "click", tabId: 1 });
  bridge.send(2, { action: "reload" });
  await until(() => finishClick);
  bridge.send(3, { action: "text", tabId: 2 });
  await until(() => bridge.replies[3]);
  assert.deepEqual(order, ["text"]);
  finishClick();
  await until(() => bridge.replies[2]);
  bridge.send(4, { action: "text", tabId: 2 });
  assert.deepEqual([order, isPolledOnReload, bridge.queue.length], [["text", "click", "reload"], false, 1]);
});

test("reload gives up at its limit and says who is busy", async () => {
  const bridge = fakeBridge();
  const background = loadBackground({ bridge });
  background.replaceHandle(() => new Promise(() => {}));
  await settle();
  bridge.send(1, { action: "click", tabId: 7 }, 30000);
  bridge.send(2, { action: "reload" }, 600);
  await until(() => bridge.replies[2]);
  assert.deepEqual(plain(bridge.replies[2]), { error: "timed-out-in-extension", executed: false, busyTabs: [7] });
});

test("restoring the defaults keeps the lists the user typed", async () => {
  const lists = { protectedHosts: "*.producao.com.br", autoLoginHosts: "localhost", shortcuts: "App | http://localhost:3000" };
  const background = loadBackground({ settings: { ...lists, showCursor: false, accentColor: "#0077CC" } });
  await settle();
  const { settings } = await background.saveSetting("reset");
  assert.deepEqual(plain({ ...settings }), { ...plain(settings), ...lists, showCursor: true, accentColor: "#C6613F" });
});

test("a command adds protected sites but never takes one out", async () => {
  const { handle, saveSetting } = loadBackground({ settings: { protectedHosts: "pay.dev" } });
  await settle();
  const list = async () => (await handle({ action: "settings", key: "autoLoginHosts", value: "" })).settings.protectedHosts;
  const save = (value) => handle({ action: "settings", key: "protectedHosts", value });
  for (const value of ["", undefined, " , "]) assert.equal((await save(value)).error, "popup-only", String(value));
  await Promise.all([save("app.dev"), save("https://pay.dev/x, *.corp.dev")]);
  assert.equal(await list(), "pay.dev, app.dev, *.corp.dev");
  assert.equal((await save("*errado")).error, "invalid-host");
  assert.equal(await list(), "pay.dev, app.dev, *.corp.dev");
  assert.equal((await saveSetting("protectedHosts", "")).settings.protectedHosts, "");
});

test("a command sees which tabs others are using and holds the one it has just opened", async () => {
  const background = loadBackground();
  const contexts = {};
  const release = {};
  background.replaceHandle(({ action }, context) => {
    contexts[action] = context;
    return new Promise((resolve) => { release[action] = resolve; });
  });
  const run = (command) => background.runInTurn({ id: 1, command }, soon());
  const running = [run({ action: "type", tabId: 1 }), run({ action: "open", url: "http://a" })];
  await settle();
  contexts.open.holdTab(5);
  const busyFor = (action) => [1, 5].filter(contexts[action].isBusyElsewhere);
  assert.deepEqual([busyFor("type"), busyFor("open")], [[5], [1]]);
  running.push(run({ action: "click", tabId: 5 }));
  await settle();
  assert.equal(contexts.click, undefined);
  release.open();
  await settle();
  assert.ok(contexts.click);
  release.click();
  release.type();
  await Promise.all(running);
  assert.equal(background.laneTails.size, 0);
});

test("an idle debugging session is released only when no command is using the tab", async () => {
  const cdpSessions = new Map([[1, { lastUsedAt: 0 }], [2, { lastUsedAt: 0 }], [3, { lastUsedAt: Date.now() }]]);
  const detachCdp = async (tabId) => { cdpSessions.delete(tabId); };
  const background = loadBackground({ globals: { cdpSessions, detachCdp } });
  let release;
  background.replaceHandle(() => new Promise((resolve) => { release = resolve; }));
  const waiting = background.runInTurn({ id: 1, command: { action: "wait", tabId: 1 } }, soon());
  await settle();
  await background.detachIdleSessions();
  assert.deepEqual(Array.from(cdpSessions.keys()), [1, 3]);
  release();
  await waiting;
  await background.detachIdleSessions();
  assert.deepEqual(Array.from(cdpSessions.keys()), [3]);
});

test("an expired command is not executed", async () => {
  const background = loadBackground();
  background.replaceHandle(() => assert.fail("não deveria executar"));
  const output = await background.runInTurn({ id: 1, command: { action: "click", tabId: 1 } }, Date.now() - 1);
  assert.deepEqual(plain(output), { error: "timed-out-in-extension", executed: false });
});

test("a queued command does not run after its client gave up", async () => {
  const background = loadBackground({ abandoned: true });
  const executed = [];
  background.replaceHandle(async ({ name }) => { executed.push(name); return { ok: true }; });
  const run = (name) => background.runInTurn({ id: 1, command: { action: "click", tabId: 1, name } }, soon());
  const [first, second] = await Promise.all([run("primeiro"), run("segundo")]);
  assert.equal(first.ok, true);
  assert.deepEqual(plain(second), { error: "client-gone", executed: false });
  assert.deepEqual(executed, ["primeiro"]);
});

test("a command whose time ran out while the bridge was being asked does not run", async () => {
  const background = loadBackground({ pendingDelayMs: 60 });
  const executed = [];
  background.replaceHandle(async ({ name }) => { executed.push(name); return { ok: true }; });
  const run = (name, deadline) => background.runInTurn({ id: 1, command: { action: "click", tabId: 1, name } }, deadline);
  const [, late] = await Promise.all([run("primeiro", soon()), run("segundo", Date.now() + 20)]);
  assert.deepEqual(plain(late), { error: "timed-out-in-extension", executed: false });
  await new Promise((resolve) => { setTimeout(resolve, 120); });
  assert.deepEqual(executed, ["primeiro"]);
});

test("a stuck command reports its progress and frees the tab after a grace period", async () => {
  const background = loadBackground();
  background.replaceHandle(({ name }, context) => {
    if (name === "seguinte") return Promise.resolve({ ok: true });
    context.progress = { executed: 2 };
    return new Promise(() => {});
  });
  const stuck = await background.runInTurn({ id: 1, command: { action: "batch", tabId: 1 } }, Date.now() + 20);
  assert.deepEqual(plain(stuck), { error: "timed-out-in-extension", executed: 2 });
  const next = await background.runInTurn({ id: 2, command: { action: "click", tabId: 1, name: "seguinte" } }, soon());
  assert.equal(next.ok, true);
});

test("host lists accept full URLs, refuse rules that never match and still read old lists", () => {
  const background = loadBackground();
  const { value } = background.normalizeSetting("protectedHosts", "https://App.Exemplo.com:8443/x, *.prod.com localhost:3000");
  assert.equal(value, "app.exemplo.com, *.prod.com, localhost");
  assert.equal(background.urlMatchesHostList("https://app.exemplo.com/login", value), true);
  assert.equal(background.urlMatchesHostList("https://a.prod.com/", value), true);
  assert.equal(background.urlMatchesHostList("https://prod.com.evil.dev/", value), false);
  for (const invalid of ["*empresa.com", ".empresa.com", "https://", "a..*", '"empresa.com"']) {
    const saved = background.normalizeSetting("protectedHosts", "ok.com " + invalid);
    assert.deepEqual([saved.error, saved.value], ["invalid-host", invalid]);
  }
  assert.equal(background.urlMatchesHostList("https://app.exemplo.com/", "https://app.exemplo.com/login"), true);
});

test("host lists cover a trailing dot, a mistyped scheme and IPv6", () => {
  const background = loadBackground();
  const { value } = background.normalizeSetting("protectedHosts", "localhost. https:/pagar.com [::1]:3000");
  assert.equal(value, "localhost, pagar.com, [::1]");
  for (const url of ["http://localhost:3000/", "http://localhost./", "https://pagar.com./x", "http://[::1]:5173/"]) {
    assert.equal(background.urlMatchesHostList(url, value), true, url);
  }
  assert.equal(background.urlMatchesHostList("https://pagar.com.br/", value), false);
});

test("the popup counts only Ghostab tabs with a single tab query across groups", async () => {
  const groups = [{ id: 1, title: "Ghostab" }, { id: 2, title: "Work" }, { id: 3, title: "Ghostab · shop" }];
  const { chrome, buildPopupState } = loadBackground();
  await settle();
  let queries = 0;
  chrome.tabs.query = async ({ groupId }) => {
    queries++;
    return [1, 2, 3, 3, -1].map((id) => ({ groupId: id })).filter((tab) => groupId === undefined || tab.groupId === groupId);
  };
  assert.equal((await buildPopupState()).tabsInGroup, 0);
  assert.equal(queries, 0);
  chrome.tabGroups.query = async () => groups;
  assert.equal((await buildPopupState()).tabsInGroup, 3);
  assert.equal(queries, 1);
  groups.pop();
  assert.equal((await buildPopupState()).tabsInGroup, 1);
  assert.equal(queries, 2);
});

test("only visual changes refresh the cursor in open groups", async () => {
  const { chrome, saveSetting } = loadBackground();
  await settle();
  let queries = 0;
  chrome.tabGroups.query = async () => { queries++; return []; };
  await saveSetting("shortcuts", "App | http://localhost:3000");
  await saveSetting("protectedHosts", "app.dev");
  await saveSetting("detachWhenIdle", false);
  await saveSetting("showCursor", true);
  assert.equal(queries, 0);
  await saveSetting("showCursor", false);
  await saveSetting("reset");
  assert.equal(queries, 2);
});

test("session changes update only affected notices and distinct badge states", async () => {
  const cdpSessions = new Map();
  const { chrome, onCdpChange } = loadBackground({ globals: { cdpSessions } });
  const badges = [];
  const messages = [];
  chrome.action = { setBadgeText: async ({ text }) => badges.push(text), setBadgeBackgroundColor: answer };
  chrome.tabs.sendMessage = async (id, { action }) => messages.push([id, action]);
  cdpSessions.set(1, {});
  onCdpChange();
  cdpSessions.set(2, {});
  onCdpChange();
  onCdpChange();
  cdpSessions.delete(1);
  onCdpChange();
  cdpSessions.delete(2);
  onCdpChange();
  assert.deepEqual(badges, ["CDP", ""]);
  assert.deepEqual(messages, [[1, "cursor-working"], [2, "cursor-working"], [1, "cursor-idle"], [2, "cursor-idle"]]);
});

test("history hides typed text, credentials in the address and typed keys", () => {
  const { summarizeCommand } = loadBackground();
  assert.equal(summarizeCommand({ action: "type", text: "minha-senha" }), "11 caracteres");
  assert.equal(summarizeCommand({ action: "open", url: "http://ana:S3nha@app.dev:8080/conta?token=abc#x" }), "app.dev:8080/conta");
  assert.equal(summarizeCommand({ action: "key", key: "1 2 shift+a Enter ctrl+a" }), "tecla • • • Enter ctrl+a");
  assert.equal(summarizeCommand({ action: "settings", key: "protectedHosts" }), "protectedHosts");
});

test("ref numbers keep growing when Chrome restarts the extension", async () => {
  const stored = {};
  const chrome = {
    storage: { local: { get: async (defaults) => ({ ...defaults, ...stored }), set: async (values) => { Object.assign(stored, plain(values)); } } },
    tabs: { query: async () => [{ id: 7 }], onRemoved: event }
  };
  const start = async () => {
    const extension = load(["accessibility.js"], ["refForNode", "resetAxRefs", "saveRefCounters", "refCountersReady"], { chrome });
    await extension.refCountersReady;
    return extension;
  };
  const before = await start();
  const refs = before.resetAxRefs(7, "pagina");
  assert.deepEqual([before.refForNode(refs, 101), before.refForNode(refs, 102), before.refForNode(refs, 101)], ["ref_1", "ref_2", "ref_1"]);
  await before.saveRefCounters({ refs, firstNewRef: undefined });
  const after = await start();
  assert.equal(after.refForNode(after.resetAxRefs(7, "pagina"), 101), "ref_3");
  assert.equal(after.refForNode(after.resetAxRefs(8, "outra"), 101), "ref_1");
});

test("front shows the tab to the person, even in a minimized window and a collapsed group", async () => {
  const updates = [];
  const { chrome, handle } = loadBackground({ getTab: async (id) => ({ id, windowId: 4, groupId: 9, url: "https://loja.test/" }) });
  chrome.tabs.update = async (id, change) => { updates.push(["tab", id, { ...change }]); };
  chrome.tabGroups.update = async (id, change) => { updates.push(["group", id, { ...change }]); };
  chrome.windows = { get: async () => ({ state: "minimized" }), update: async (id, change) => { updates.push(["window", id, { ...change }]); } };
  const result = await handle({ action: "front", tabId: 7 }, {});
  assert.deepEqual({ ...result }, { ok: true, tabId: 7, windowId: 4 });
  assert.deepEqual(updates, [["group", 9, { collapsed: false }], ["tab", 7, { active: true }], ["window", 4, { state: "normal" }], ["window", 4, { focused: true }]]);
});

test("front answers no-tab for a closed tab, and no other command takes the screen", async () => {
  const updates = [];
  const { chrome, handle } = loadBackground({ getTab: async (id) => { if (id === 8) throw new Error("closed"); return { id, windowId: 4, url: "https://loja.test/" }; } });
  chrome.windows = { get: async () => ({ state: "normal" }), update: async () => { updates.push("window"); } };
  chrome.tabs.update = async () => { updates.push("tab"); };
  assert.equal((await handle({ action: "front", tabId: 8 }, {})).error, "no-tab");
  await handle({ action: "attach", tabId: 7, focus: true }, {});
  assert.deepEqual(updates, []);
});
