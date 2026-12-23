const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const bridge = require("../bridge.cjs");
const cli = require("../cli.cjs");
const silentDebugger = require("../silent-debugger.cjs");
const manifest = require("../manifest.json");

test("manifest.json public key matches bridge extensionId", () => {
  const der = Buffer.from(manifest.key, "base64");
  const hex = crypto.createHash("sha256").update(der).digest("hex").slice(0, 32);
  const computedId = hex.replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
  assert.equal(computedId, bridge.extensionId);
});

test("the page helpers install once and replace the ones an older version left in the page", () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
  const [, wanted] = /^const pageHelpersVersion = (\d+);$/m.exec(read("actions.js"));
  const window = { addEventListener: () => {}, __ghostabPage: { version: Number(wanted) - 1 } };
  const context = vm.createContext({ window, document: {} });
  vm.runInContext(read("page.js"), context);
  const installed = window.__ghostabPage;
  vm.runInContext(read("page.js"), context);
  assert.equal(installed.version, Number(wanted));
  assert.equal(window.__ghostabPage, installed);
});

test("parseExtraDirs respects platform delimiter rules", () => {
  assert.deepEqual(
    bridge.parseExtraDirs("C:\\prints;D:\\evidencias", "win32"),
    ["C:\\prints", "D:\\evidencias"]
  );
  assert.deepEqual(
    bridge.parseExtraDirs("/var/prints:/tmp/evidencias;/opt/out", "darwin"),
    ["/var/prints", "/tmp/evidencias", "/opt/out"]
  );
});

test("allowedImagePath accepts temp dirs and rejects invalid destinations", () => {
  const tmpFile = path.join(os.tmpdir(), "ghostab-unit-test", "shot.png");
  const resolvedTmp = bridge.allowedImagePath(tmpFile);
  assert.ok(resolvedTmp && resolvedTmp.endsWith(path.join("ghostab-unit-test", "shot.png")));

  if (process.platform !== "win32") {
    const slashTmp = bridge.allowedImagePath("/tmp/ghostab-test-shot.jpg");
    assert.ok(slashTmp && slashTmp.endsWith("ghostab-test-shot.jpg"));
  }

  assert.equal(bridge.allowedImagePath(path.join(os.tmpdir(), "bad.txt")), null);
  assert.equal(bridge.allowedImagePath(path.join(os.homedir(), "forbidden.png")), null);
});

test("validateUploadFiles blocks secrets and hidden folders", () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "ghostab-upload-"));
  try {
    const okFile = path.join(sandbox, "sample.txt");
    const envFile = path.join(sandbox, ".env");
    const secretFile = path.join(sandbox, "api-token.json");
    const hiddenDir = path.join(sandbox, ".hidden");
    const hiddenFile = path.join(hiddenDir, "ok.txt");
    fs.mkdirSync(hiddenDir, { recursive: true });
    fs.writeFileSync(okFile, "ok");
    fs.writeFileSync(envFile, "SECRET=1");
    fs.writeFileSync(secretFile, "{}");
    fs.writeFileSync(hiddenFile, "hidden");

    const allowed = bridge.validateUploadFiles(okFile, [sandbox]);
    assert.equal(allowed.length, 1);
    assert.equal(path.basename(allowed[0]), "sample.txt");

    assert.equal(bridge.validateUploadFiles(envFile, [sandbox]), null);
    assert.equal(bridge.validateUploadFiles(secretFile, [sandbox]), null);
    assert.equal(bridge.validateUploadFiles(hiddenFile, [sandbox]), null);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test("cli.buildRequest parses English and legacy Portuguese commands", () => {
  const openReq = cli.buildRequest(["open", "http://localhost:3000", "--group", "checkout"]);
  assert.equal(openReq.route, "/command");
  assert.equal(openReq.body.action, "open");
  assert.equal(openReq.body.url, "http://localhost:3000");
  assert.equal(openReq.body.groupName, "Ghostab · checkout");

  const clickRef = cli.buildRequest(["click", "ref_12", "42", "double"]);
  assert.deepEqual(clickRef.body, {
    action: "click",
    ref: "ref_12",
    tabId: 42,
    doubleClick: true,
    tripleClick: false,
    button: undefined
  });

  const legacyClick = cli.buildRequest(["clicar", "120,340", "7", "direito"]);
  assert.equal(legacyClick.body.action, "click");
  assert.equal(legacyClick.body.x, 120);
  assert.equal(legacyClick.body.y, 340);
  assert.equal(legacyClick.body.button, "right");

  const macKey = cli.buildRequest(["key", "cmd+a", "9"]);
  assert.equal(macKey.body.action, "key");
  assert.equal(macKey.body.key, "cmd+a");
  assert.equal(macKey.body.tabId, 9);

  const silent = cli.buildRequest(["silent-debugger", "status"]);
  assert.equal(silent.body.localScript, "silent-debugger.cjs");
  assert.equal(silent.body.mode, "status");
});

test("silent-debugger parses Chrome status on macOS and Linux", () => {
  const macWithoutFlag = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --type=renderer",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ].join("\n");
  assert.deepEqual(silentDebugger.parseRunningChromeStatus(macWithoutFlag, "darwin"), {
    running: true,
    silent: false
  });

  const macWithFlag = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --silent-debugger-extension-api";
  assert.deepEqual(silentDebugger.parseRunningChromeStatus(macWithFlag, "darwin"), {
    running: true,
    silent: true
  });

  const linuxWithFlag = "/usr/bin/google-chrome-stable --silent-debugger-extension-api";
  assert.deepEqual(silentDebugger.parseRunningChromeStatus(linuxWithFlag, "linux"), {
    running: true,
    silent: true
  });

  assert.deepEqual(silentDebugger.parseRunningChromeStatus("", "darwin"), {
    running: false,
    silent: false
  });

  assert.match(silentDebugger.buildMacInfoPlist(), /Chrome Ghostab/);
  assert.match(silentDebugger.buildLinuxDesktopEntry("/usr/bin/google-chrome"), /--silent-debugger-extension-api/);
});
