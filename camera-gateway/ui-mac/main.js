// ── Crash-safe bootstrap ───────────────────────────────────
// This file MUST NOT throw before the crash logging is set up.
// Every top-level require is wrapped in try/catch.

let fs, path, os, app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, dialog, spawn, execSync, Store;

try {
  fs = require("fs");
  path = require("path");
  os = require("os");
  ({ app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, dialog } = require("electron"));
  ({ spawn, execSync } = require("child_process"));
  Store = require("electron-store");
} catch (e) {
  // If even basic requires fail, write to stderr and exit
  process.stderr.write(`[FATAL] Failed to load modules: ${e.message}\n${e.stack}\n`);
  process.exit(1);
}

// ── Diagnostic Log Directory ───────────────────────────────
const DIAG_LOG_DIR = path.join(os.homedir(), "Library", "Logs", "AyonixCameraGateway");
const DIAG_LOG_FILE = path.join(DIAG_LOG_DIR, "startup.log");
const CRASH_LOG_FILE = path.join(DIAG_LOG_DIR, "crash.log");

try { fs.mkdirSync(DIAG_LOG_DIR, { recursive: true }); } catch {}

const DIAGNOSE_MODE = process.argv.includes("--diagnose");

function diagLog(level, msg, data) {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level}] ${msg}${data ? " " + JSON.stringify(data) : ""}\n`;
  try { fs.appendFileSync(DIAG_LOG_FILE, line); } catch {}
  if (DIAGNOSE_MODE || level === "ERROR" || level === "FATAL") {
    process.stderr.write(line);
  }
}

diagLog("INFO", "=== Ayonix Camera Gateway starting ===");
diagLog("INFO", "Process args", process.argv);
diagLog("INFO", "Electron version", process.versions.electron);
diagLog("INFO", "Node version", process.versions.node);
diagLog("INFO", "Chrome version", process.versions.chrome);
diagLog("INFO", "Arch", { arch: process.arch, platform: process.platform });

// ── Global crash handlers ──────────────────────────────────
process.on("uncaughtException", (err) => {
  const msg = `[UNCAUGHT EXCEPTION] ${err.message}\n${err.stack}\n`;
  diagLog("FATAL", msg);
  try { fs.appendFileSync(CRASH_LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`); } catch {}
  // Show dialog if app is ready
  try {
    if (app.isReady()) {
      dialog.showErrorBox(
        "Ayonix Camera Gateway - Startup Error",
        `The gateway encountered an unexpected error:\n\n${err.message}\n\nLogs: ${DIAG_LOG_DIR}\n\nPlease report this issue.`
      );
    }
  } catch {}
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  diagLog("ERROR", "Unhandled promise rejection", { reason: String(reason) });
  try { fs.appendFileSync(CRASH_LOG_FILE, `[${new Date().toISOString()}] [UNHANDLED REJECTION] ${reason}\n`); } catch {}
});

// Signal handlers for native crashes
for (const sig of ["SIGABRT", "SIGSEGV", "SIGTERM"]) {
  process.on(sig, () => {
    const msg = `Received ${sig}`;
    diagLog("FATAL", msg);
    try { fs.appendFileSync(CRASH_LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`); } catch {}
    process.exit(1);
  });
}

// ── Electron crashReporter ─────────────────────────────────
try {
  const { crashReporter } = require("electron");
  crashReporter.start({
    productName: "AyonixCameraGateway",
    submitURL: "", // no remote submission — local only
    uploadToServer: false,
    compress: false,
  });
  diagLog("INFO", "crashReporter started");
} catch (e) {
  diagLog("ERROR", "Failed to start crashReporter", { error: e.message });
}

// ── Environment diagnostics ────────────────────────────────
function collectDiagnostics() {
  const diag = {
    timestamp: new Date().toISOString(),
    app: {
      version: app.getVersion(),
      isPackaged: app.isPackaged,
      path: app.getAppPath(),
      exePath: app.getPath("exe"),
      resourcesPath: app.isPackaged ? process.resourcesPath : "N/A (dev)",
    },
    system: {
      macosVersion: (() => { try { return execSync("sw_vers -productVersion", { encoding: "utf-8" }).trim(); } catch { return "unknown"; } })(),
      buildVersion: (() => { try { return execSync("sw_vers -buildVersion", { encoding: "utf-8" }).trim(); } catch { return "unknown"; } })(),
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model || "unknown",
      totalMemory: `${Math.round(os.totalmem() / 1024 / 1024 / 1024)}GB`,
    },
    location: {
      isRunningFromDMG: false,
      isRunningFromApplications: false,
      appPath: "",
    },
    signing: {
      status: "unknown",
      details: "",
    },
    entitlements: "",
    gatewayBinary: {
      exists: false,
      path: "",
      arch: "",
    },
    sandbox: {
      isSandboxed: app.isInApplicationsFolder ? "API available" : "API unavailable",
    },
  };

  // Check if running from DMG (mounted volume)
  try {
    const appPath = app.isPackaged ? app.getPath("exe").replace(/\/Contents\/MacOS\/.*$/, "") : app.getAppPath();
    diag.location.appPath = appPath;
    diag.location.isRunningFromDMG = appPath.startsWith("/Volumes/");
    diag.location.isRunningFromApplications = appPath.startsWith("/Applications");
  } catch {}

  // Code signing status
  try {
    if (app.isPackaged) {
      const appBundle = app.getPath("exe").replace(/\/Contents\/MacOS\/.*$/, "");
      const result = execSync(`codesign -vvv --deep --strict "${appBundle}" 2>&1`, { encoding: "utf-8", timeout: 10000 });
      diag.signing.status = "valid";
      diag.signing.details = result.trim();
    } else {
      diag.signing.status = "dev-mode";
    }
  } catch (e) {
    diag.signing.status = "invalid";
    diag.signing.details = e.message;
  }

  // Entitlements
  try {
    if (app.isPackaged) {
      const appBundle = app.getPath("exe").replace(/\/Contents\/MacOS\/.*$/, "");
      diag.entitlements = execSync(`codesign -d --entitlements :- "${appBundle}" 2>&1`, { encoding: "utf-8", timeout: 5000 }).trim();
    }
  } catch {}

  // Gateway binary check
  try {
    const binPath = getGatewayBinPath();
    diag.gatewayBinary.path = binPath;
    diag.gatewayBinary.exists = fs.existsSync(binPath);
    if (diag.gatewayBinary.exists) {
      try {
        diag.gatewayBinary.arch = execSync(`file "${binPath}"`, { encoding: "utf-8", timeout: 5000 }).trim();
      } catch {}
    }
  } catch {}

  return diag;
}

// ── Constants ──────────────────────────────────────────────
const SERVICE_PORT = 17610;
const SERVICE_URL = `http://127.0.0.1:${SERVICE_PORT}`;
const POLL_INTERVAL = 5000;
const CONFIG_DIR = path.join(os.homedir(), ".ayonix-gateway");
const LOG_FILE = path.join(CONFIG_DIR, "gateway.log");
const LAUNCH_AGENT_LABEL = "com.ayonix.camera-gateway";
const LAUNCH_AGENT_PATH = path.join(
  os.homedir(),
  "Library",
  "LaunchAgents",
  `${LAUNCH_AGENT_LABEL}.plist`
);

let store;
try {
  store = new Store();
  diagLog("INFO", "electron-store initialized");
} catch (e) {
  diagLog("ERROR", "Failed to init electron-store, using in-memory fallback", { error: e.message });
  // In-memory fallback so app doesn't crash
  const memStore = {};
  store = {
    get: (k, def) => memStore[k] !== undefined ? memStore[k] : def,
    set: (k, v) => { memStore[k] = v; },
    delete: (k) => { delete memStore[k]; },
  };
}

let mainWindow = null;
let tray = null;
let gatewayProcess = null;
let pollTimer = null;
let quitting = false;
let startupDiagnostics = null;

// ── Gateway binary path ────────────────────────────────────
function getGatewayBinPath() {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const binName = `gateway-macos-${arch}`;

  if (app.isPackaged) {
    return path.join(process.resourcesPath, "gateway-bin", binName);
  }
  return path.join(__dirname, "..", "dist", binName);
}

// ── Ensure config dir ──────────────────────────────────────
function ensureConfigDir() {
  try {
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
  } catch (e) {
    diagLog("ERROR", "Failed to create config dir", { error: e.message });
  }
}

// ── Gateway process management ─────────────────────────────
function startGateway() {
  if (gatewayProcess && !gatewayProcess.killed) return;

  ensureConfigDir();
  const binPath = getGatewayBinPath();

  if (!fs.existsSync(binPath)) {
    const msg = `Gateway binary not found: ${binPath}`;
    diagLog("ERROR", msg);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("startup-error", {
        error: msg,
        suggestion: "The gateway binary is missing from the app bundle. This may indicate a corrupted installation. Try re-downloading the DMG.",
      });
    }
    return;
  }

  // Verify binary is executable
  try {
    fs.accessSync(binPath, fs.constants.X_OK);
  } catch {
    diagLog("WARN", "Binary not executable, attempting chmod", { binPath });
    try { fs.chmodSync(binPath, 0o755); } catch (e) {
      diagLog("ERROR", "Failed to chmod binary", { error: e.message });
    }
  }

  const env = {
    ...process.env,
    GATEWAY_ID: store.get("gateway_id", ""),
    GATEWAY_TOKEN: store.get("gateway_token", ""),
    CLOUD_API_BASE: store.get("cloud_api_base", ""),
    POLL_INTERVAL_MS: "2000",
  };

  let logStream;
  try {
    logStream = fs.createWriteStream(LOG_FILE, { flags: "a" });
  } catch (e) {
    diagLog("ERROR", "Failed to open log file", { error: e.message });
    logStream = null;
  }

  try {
    gatewayProcess = spawn(binPath, [], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
    });

    if (logStream) {
      gatewayProcess.stdout.pipe(logStream);
      gatewayProcess.stderr.pipe(logStream);
    }

    gatewayProcess.on("exit", (code) => {
      diagLog("INFO", `Gateway process exited`, { code });
      gatewayProcess = null;
      sendStatus();
    });

    gatewayProcess.on("error", (err) => {
      diagLog("ERROR", "Gateway process error", { error: err.message });
      gatewayProcess = null;
    });

    diagLog("INFO", "Gateway process started", { pid: gatewayProcess.pid, binPath });
  } catch (e) {
    diagLog("ERROR", "Failed to spawn gateway process", { error: e.message });
    gatewayProcess = null;
  }
}

function stopGateway() {
  if (gatewayProcess && !gatewayProcess.killed) {
    try {
      gatewayProcess.kill("SIGTERM");
    } catch (e) {
      diagLog("WARN", "Error killing gateway process", { error: e.message });
    }
    gatewayProcess = null;
  }
}

function isGatewayRunning() {
  return gatewayProcess !== null && !gatewayProcess.killed;
}

// ── Status polling ─────────────────────────────────────────
async function getStatus() {
  const paired = !!(store.get("gateway_id") && store.get("gateway_token"));
  const running = isGatewayRunning();

  let online = false;
  let tenantName = store.get("tenant_name", "");
  let version = "1.0.0";
  try { version = app.getVersion(); } catch {}

  if (running) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${SERVICE_URL}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      online = res.ok;
    } catch {
      online = false;
    }
  }

  return { paired, running, online, tenantName, version, gatewayId: store.get("gateway_id", "") };
}

async function sendStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      const status = await getStatus();
      mainWindow.webContents.send("status-update", status);
      updateTray(status);
    } catch (e) {
      diagLog("ERROR", "sendStatus failed", { error: e.message });
    }
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(sendStatus, POLL_INTERVAL);
}

// ── Tray ───────────────────────────────────────────────────
function updateTray(status) {
  if (!tray) return;
  try {
    const statusText = status.running
      ? status.online ? "● Online" : "○ Starting..."
      : "○ Stopped";
    const pairText = status.paired
      ? `Paired: ${status.tenantName || status.gatewayId}`
      : "Not paired";

    const menu = Menu.buildFromTemplate([
      { label: `Ayonix Gateway v${status.version}`, enabled: false },
      { label: `${statusText} — ${pairText}`, enabled: false },
      { type: "separator" },
      {
        label: status.running ? "Stop Gateway" : "Start Gateway",
        click: () => {
          if (status.running) { stopGateway(); } else { startGateway(); }
          setTimeout(sendStatus, 1000);
        },
      },
      { type: "separator" },
      {
        label: status.paired ? "Re-pair..." : "Pair Gateway...",
        click: () => { mainWindow?.show(); mainWindow?.webContents.send("show-pair"); },
      },
      {
        label: "Open Cloud Portal",
        click: () => shell.openExternal("https://frs.ayonix.com/settings/gateways"),
      },
      { type: "separator" },
      {
        label: "Show Logs",
        click: () => { mainWindow?.show(); mainWindow?.webContents.send("show-logs"); },
      },
      {
        label: "Show Diagnostics",
        click: () => { mainWindow?.show(); mainWindow?.webContents.send("show-diagnostics"); },
      },
      { type: "separator" },
      {
        label: "Quit",
        click: () => { quitting = true; stopGateway(); app.quit(); },
      },
    ]);
    tray.setContextMenu(menu);
    tray.setToolTip(`Ayonix Gateway — ${statusText}`);
  } catch (e) {
    diagLog("ERROR", "updateTray failed", { error: e.message });
  }
}

// ── Window ─────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 620,
    resizable: false,
    titleBarStyle: "hiddenInset",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

  mainWindow.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    sendStatus();

    // Send startup diagnostics if available
    if (startupDiagnostics) {
      mainWindow.webContents.send("diagnostics-data", startupDiagnostics);
    }

    // If running from DMG, show warning
    if (startupDiagnostics?.location?.isRunningFromDMG) {
      mainWindow.webContents.send("dmg-warning");
    }
  });
}

// ── IPC Handlers ───────────────────────────────────────────
function setupIPC() {
  ipcMain.handle("get-status", async () => getStatus());

  ipcMain.handle("start-gateway", () => {
    startGateway();
    return true;
  });

  ipcMain.handle("stop-gateway", () => {
    stopGateway();
    return true;
  });

  ipcMain.handle("pair", async (_event, code) => {
    const cloudApiBase = store.get("cloud_api_base", "");
    const apiBase = cloudApiBase || "https://uixndefeaygcalhomppw.supabase.co/functions/v1/gateway-api";

    try {
      const res = await fetch(`${apiBase}/gateways/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: code.toUpperCase(),
          name: os.hostname(),
          os: `darwin ${process.arch}`,
          version: app.getVersion(),
        }),
      });
      const data = await res.json();
      if (!res.ok) return { success: false, error: data.error || "Pairing failed" };

      store.set("gateway_id", data.gateway_id);
      store.set("gateway_token", data.gateway_token);
      store.set("cloud_api_base", data.cloud_api_base);
      store.set("tenant_id", data.tenant_id);
      store.set("tenant_name", data.tenant_name || "");

      stopGateway();
      setTimeout(() => startGateway(), 500);

      return { success: true, tenantName: data.tenant_name || "" };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle("unpair", () => {
    stopGateway();
    store.delete("gateway_id");
    store.delete("gateway_token");
    store.delete("cloud_api_base");
    store.delete("tenant_id");
    store.delete("tenant_name");
    sendStatus();
    return true;
  });

  ipcMain.handle("get-logs", () => {
    try {
      if (fs.existsSync(LOG_FILE)) {
        const content = fs.readFileSync(LOG_FILE, "utf-8");
        const lines = content.split("\n");
        return lines.slice(-200).join("\n");
      }
    } catch {}
    return "No logs available.";
  });

  ipcMain.handle("copy-log-path", () => {
    const { clipboard } = require("electron");
    clipboard.writeText(LOG_FILE);
    return LOG_FILE;
  });

  ipcMain.handle("open-portal", () => {
    shell.openExternal("https://frs.ayonix.com/settings/gateways");
  });

  ipcMain.handle("get-autostart", () => {
    return fs.existsSync(LAUNCH_AGENT_PATH);
  });

  ipcMain.handle("set-autostart", (_event, enabled) => {
    if (enabled) {
      installLaunchAgent();
    } else {
      removeLaunchAgent();
    }
    return enabled;
  });

  // ── New diagnostic IPC handlers ────────────────────────
  ipcMain.handle("get-diagnostics", () => {
    return collectDiagnostics();
  });

  ipcMain.handle("copy-diagnostics", () => {
    const diag = collectDiagnostics();
    const text = JSON.stringify(diag, null, 2);
    const { clipboard } = require("electron");
    clipboard.writeText(text);
    return text;
  });

  ipcMain.handle("open-log-folder", () => {
    shell.openPath(DIAG_LOG_DIR);
  });

  ipcMain.handle("get-startup-logs", () => {
    try {
      if (fs.existsSync(DIAG_LOG_FILE)) {
        return fs.readFileSync(DIAG_LOG_FILE, "utf-8");
      }
    } catch {}
    return "No startup logs available.";
  });
}

// ── LaunchAgent (auto-start) ───────────────────────────────
function installLaunchAgent() {
  try {
    const appPath = app.isPackaged
      ? app.getPath("exe").replace(/\/Contents\/MacOS\/.*$/, "")
      : process.execPath;

    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${LAUNCH_AGENT_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>open</string>
        <string>-a</string>
        <string>${appPath}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>`;

    const dir = path.dirname(LAUNCH_AGENT_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(LAUNCH_AGENT_PATH, plist);
    try { execSync(`launchctl load "${LAUNCH_AGENT_PATH}"`); } catch {}
    diagLog("INFO", "LaunchAgent installed", { path: LAUNCH_AGENT_PATH });
  } catch (e) {
    diagLog("ERROR", "Failed to install LaunchAgent", { error: e.message });
  }
}

function removeLaunchAgent() {
  try { execSync(`launchctl unload "${LAUNCH_AGENT_PATH}"`); } catch {}
  try { fs.unlinkSync(LAUNCH_AGENT_PATH); } catch {}
}

// ── Startup checks ─────────────────────────────────────────
function performStartupChecks() {
  diagLog("INFO", "Performing startup checks...");

  // 1. Collect diagnostics
  startupDiagnostics = collectDiagnostics();
  diagLog("INFO", "Diagnostics collected", startupDiagnostics);

  // 2. DMG detection — warn but don't crash
  if (startupDiagnostics.location.isRunningFromDMG) {
    diagLog("WARN", "App is running from a mounted DMG volume. This is unsupported.");
    // We'll show a UI warning, but let the app continue to load
  }

  // 3. Verify gateway binary exists & arch matches
  if (app.isPackaged) {
    const binPath = getGatewayBinPath();
    if (!fs.existsSync(binPath)) {
      diagLog("ERROR", "Gateway binary missing from bundle", { expected: binPath });
    } else {
      try {
        const fileInfo = execSync(`file "${binPath}"`, { encoding: "utf-8", timeout: 5000 });
        const expectedArch = process.arch === "arm64" ? "arm64" : "x86_64";
        if (!fileInfo.includes(expectedArch) && !fileInfo.includes("universal")) {
          diagLog("ERROR", "Gateway binary arch mismatch", { expected: expectedArch, actual: fileInfo.trim() });
        } else {
          diagLog("INFO", "Gateway binary arch verified", { arch: expectedArch });
        }
      } catch (e) {
        diagLog("WARN", "Could not verify binary arch", { error: e.message });
      }
    }
  }

  // 4. Check quarantine attributes
  if (app.isPackaged) {
    try {
      const appBundle = app.getPath("exe").replace(/\/Contents\/MacOS\/.*$/, "");
      const xattr = execSync(`xattr -l "${appBundle}" 2>/dev/null || true`, { encoding: "utf-8", timeout: 5000 });
      if (xattr.includes("com.apple.quarantine")) {
        diagLog("WARN", "App has quarantine attribute", { xattr: xattr.trim() });
      } else {
        diagLog("INFO", "No quarantine attribute found");
      }
    } catch {}
  }

  diagLog("INFO", "Startup checks complete");
}

// ── App lifecycle ──────────────────────────────────────────
app.on("ready", () => {
  diagLog("INFO", "App ready event fired");

  try {
    setupIPC();
    diagLog("INFO", "IPC handlers registered");
  } catch (e) {
    diagLog("FATAL", "Failed to set up IPC", { error: e.message });
  }

  // Run startup checks (non-fatal)
  try {
    performStartupChecks();
  } catch (e) {
    diagLog("ERROR", "Startup checks failed", { error: e.message, stack: e.stack });
  }

  // Create tray (non-fatal)
  try {
    tray = new Tray(nativeImage.createEmpty());
    tray.setToolTip("Ayonix Camera Gateway");
    tray.on("click", () => mainWindow?.show());
    diagLog("INFO", "Tray created");
  } catch (e) {
    diagLog("ERROR", "Failed to create tray", { error: e.message });
  }

  // Create window (non-fatal)
  try {
    createWindow();
    diagLog("INFO", "Window created");
  } catch (e) {
    diagLog("FATAL", "Failed to create window", { error: e.message, stack: e.stack });
    dialog.showErrorBox(
      "Ayonix Camera Gateway - Startup Error",
      `Failed to create the application window:\n\n${e.message}\n\nLogs: ${DIAG_LOG_DIR}`
    );
    app.quit();
    return;
  }

  startPolling();

  // Auto-start gateway if paired — but NOT if running from DMG
  if (startupDiagnostics?.location?.isRunningFromDMG) {
    diagLog("WARN", "Skipping auto-start: running from DMG");
  } else if (store.get("gateway_id") && store.get("gateway_token")) {
    diagLog("INFO", "Auto-starting gateway (paired)");
    startGateway();
  }

  // First run
  if (!store.get("first_run_done")) {
    store.set("first_run_done", true);
    mainWindow?.webContents.once("did-finish-load", () => {
      mainWindow?.webContents.send("first-run");
    });
  }

  diagLog("INFO", "App startup complete");
});

app.on("activate", () => mainWindow?.show());

app.on("before-quit", () => { quitting = true; });

app.on("window-all-closed", (e) => {
  if (process.platform === "darwin") e?.preventDefault?.();
});

// Menu bar app — hide dock icon (non-fatal)
try { app.dock?.hide(); } catch {}
