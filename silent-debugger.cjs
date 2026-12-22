#!/usr/bin/env node
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const silentFlag = "--silent-debugger-extension-api";

function parseRunningChromeStatus(psOutput, platform = process.platform) {
  const lines = String(psOutput || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const isBrowserMain = (line) => {
    if (line.includes("--type=")) return false;
    if (platform === "darwin") return /Google Chrome\.app\/Contents\/MacOS\/Google Chrome\b/.test(line);
    return /(?:^|\/)(?:google-chrome(?:-stable)?|chromium(?:-browser)?)(?:\s|$)/.test(line);
  };
  const mainProcess = lines.find(isBrowserMain);
  if (!mainProcess) return { running: false, silent: false };
  return { running: true, silent: mainProcess.includes(silentFlag) };
}

function detectMacChromeApp() {
  const candidates = [
    "/Applications/Google Chrome.app",
    path.join(os.homedir(), "Applications", "Google Chrome.app")
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function getMacLauncherPath() {
  return path.join(os.homedir(), "Applications", "Chrome Ghostab.app");
}

function buildMacInfoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>pt_BR</string>
  <key>CFBundleExecutable</key>
  <string>chrome-ghostab</string>
  <key>CFBundleIconFile</key>
  <string>app.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.ghostab.chrome-launcher</string>
  <key>CFBundleName</key>
  <string>Chrome Ghostab</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
`;
}

function createMacLauncher() {
  const chromeApp = detectMacChromeApp();
  const launcherPath = getMacLauncherPath();
  const contentsDir = path.join(launcherPath, "Contents");
  const macOsDir = path.join(contentsDir, "MacOS");
  const resourcesDir = path.join(contentsDir, "Resources");
  fs.mkdirSync(macOsDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  fs.writeFileSync(path.join(contentsDir, "Info.plist"), buildMacInfoPlist(), "utf8");

  const execPath = path.join(macOsDir, "chrome-ghostab");
  const script = `#!/bin/sh
open -a "${chromeApp}" --args ${silentFlag} "$@"
`;
  fs.writeFileSync(execPath, script, { mode: 0o755 });

  const chromeIcon = path.join(chromeApp, "Contents", "Resources", "app.icns");
  if (fs.existsSync(chromeIcon)) {
    fs.copyFileSync(chromeIcon, path.join(resourcesDir, "app.icns"));
  }
  return launcherPath;
}

function readPosixChromeStatus() {
  const args = process.platform === "darwin" ? ["-axo", "command"] : ["-eo", "args"];
  const result = spawnSync("ps", args, { encoding: "utf8" });
  return parseRunningChromeStatus(result.stdout || "", process.platform);
}

function printChromeStatus(status) {
  if (!status.running) {
    console.log("Chrome aberto agora: não está aberto");
  } else if (status.silent) {
    console.log("Chrome aberto agora: SEM a faixa de depuração (opção ativa)");
  } else {
    console.log("Chrome aberto agora: COM a faixa de depuração (opção inativa)");
  }
}

function handleMac(mode) {
  const launcherPath = getMacLauncherPath();
  const chromeApp = detectMacChromeApp();
  switch (mode) {
    case "on":
    case "all": {
      const created = createMacLauncher();
      console.log("Atalho criado: " + created);
      console.log("Encerre o Chrome (Cmd+Q) e abra pelo Chrome Ghostab.app ou rode: node cli.cjs silent-debugger launch");
      break;
    }
    case "off": {
      if (fs.existsSync(launcherPath)) {
        fs.rmSync(launcherPath, { recursive: true, force: true });
      }
      console.log("Atalho removido: " + launcherPath);
      console.log("Encerre o Chrome (Cmd+Q) e abra normalmente para a faixa voltar.");
      break;
    }
    case "launch": {
      const current = readPosixChromeStatus();
      if (current.running && !current.silent) {
        console.log("Aviso: o Chrome já está aberto sem a flag. Encerre com Cmd+Q antes de abrir novamente para a faixa sumir.");
      }
      const child = spawn("open", ["-a", chromeApp, "--args", silentFlag], { detached: true, stdio: "ignore" });
      child.unref();
      console.log("Abrindo Chrome com " + silentFlag + "...");
      return;
    }
    case "status":
      break;
    default:
      console.log("Uso: node cli.cjs silent-debugger status | on | off | launch");
      process.exit(1);
  }
  printChromeStatus(readPosixChromeStatus());
  const exists = fs.existsSync(launcherPath);
  console.log("  [" + (exists ? "sem faixa" : "não criado") + "] " + launcherPath);
}

function detectLinuxChromeBinary() {
  const candidates = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  for (const bin of candidates) {
    const check = spawnSync("which", [bin], { encoding: "utf8" });
    if (check.status === 0 && check.stdout.trim()) return check.stdout.trim();
  }
  return "google-chrome";
}

function getLinuxDesktopPath() {
  return path.join(os.homedir(), ".local", "share", "applications", "chrome-ghostab.desktop");
}

function buildLinuxDesktopEntry(chromeBinary) {
  return `[Desktop Entry]
Version=1.0
Name=Chrome Ghostab (sem faixa)
Comment=Google Chrome sem a faixa de depuração do Ghostab
Exec=${chromeBinary} ${silentFlag} %U
Terminal=false
Icon=google-chrome
Type=Application
Categories=Network;WebBrowser;
`;
}

function handleLinux(mode) {
  const desktopPath = getLinuxDesktopPath();
  const chromeBinary = detectLinuxChromeBinary();
  switch (mode) {
    case "on":
    case "all": {
      fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
      fs.writeFileSync(desktopPath, buildLinuxDesktopEntry(chromeBinary), { mode: 0o755 });
      console.log("Atalho criado: " + desktopPath);
      console.log("Feche todas as janelas do Chrome e abra por esse atalho ou rode: node cli.cjs silent-debugger launch");
      break;
    }
    case "off": {
      if (fs.existsSync(desktopPath)) fs.unlinkSync(desktopPath);
      console.log("Atalho removido: " + desktopPath);
      console.log("Feche todas as janelas do Chrome e abra normalmente para a faixa voltar.");
      break;
    }
    case "launch": {
      const current = readPosixChromeStatus();
      if (current.running && !current.silent) {
        console.log("Aviso: o Chrome já está aberto sem a flag. Feche todas as janelas antes de abrir novamente para a faixa sumir.");
      }
      const child = spawn(chromeBinary, [silentFlag], { detached: true, stdio: "ignore" });
      child.on("error", (error) => {
        console.error("Não foi possível abrir " + chromeBinary + ": " + error.message);
        process.exitCode = 1;
      });
      child.unref();
      console.log("Abrindo Chrome com " + silentFlag + "...");
      return;
    }
    case "status":
      break;
    default:
      console.log("Uso: node cli.cjs silent-debugger status | on | off | launch");
      process.exit(1);
  }
  printChromeStatus(readPosixChromeStatus());
  const exists = fs.existsSync(desktopPath);
  console.log("  [" + (exists ? "sem faixa" : "não criado") + "] " + desktopPath);
}

function handleWindows(mode) {
  const psScript = path.join(__dirname, "silent-debugger.ps1");
  const run = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, mode], { stdio: "inherit" });
  process.exit(run.status === null ? 1 : run.status);
}

function main(modeArg) {
  const mode = String(modeArg || "status").toLowerCase();
  if (process.platform === "win32") {
    handleWindows(mode);
    return;
  }
  if (process.platform === "darwin") {
    handleMac(mode);
    return;
  }
  handleLinux(mode);
}

if (require.main === module) {
  main(process.argv[2]);
}

module.exports = {
  silentFlag,
  parseRunningChromeStatus,
  buildMacInfoPlist,
  buildLinuxDesktopEntry
};
