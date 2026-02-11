const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, dialog } = require("electron");
const { spawn, execSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const Store = require("electron-store");

const store = new Store();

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

let mainWindow = null;
let tray = null;
let gatewayProcess = null;
let pollTimer = null;
let quitting = false;

// ── Gateway binary path ────────────────────────────────────
function getGatewayBinPath() {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const binName = `gateway-macos-${arch}`;

  // In packaged app, binaries are in Resources
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "gateway-bin", binName);
  }
  // In dev, use the dist folder
  return path.join(__dirname, "..", "dist", binName);
}

// ── Ensure config dir ──────────────────────────────────────
function ensureConfigDir() {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
}

// ── Gateway process management ─────────────────────────────
function startGateway() {
  if (gatewayProcess && !gatewayProcess.killed) return;

  ensureConfigDir();
  const binPath = getGatewayBinPath();

  if (!fs.existsSync(binPath)) {
    console.error("Gateway binary not found:", binPath);
    return;
  }

  // Read env from stored credentials
  const env = {
    ...process.env,
    GATEWAY_ID: store.get("gateway_id", ""),
    GATEWAY_TOKEN: store.get("gateway_token", ""),
    CLOUD_API_BASE: store.get("cloud_api_base", ""),
    POLL_INTERVAL_MS: "2000",
  };

  const logStream = fs.createWriteStream(LOG_FILE, { flags: "a" });

  gatewayProcess = spawn(binPath, [], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
  });

  gatewayProcess.stdout.pipe(logStream);
  gatewayProcess.stderr.pipe(logStream);

  gatewayProcess.on("exit", (code) => {
    console.log(`Gateway process exited with code ${code}`);
    gatewayProcess = null;
    sendStatus();
  });

  gatewayProcess.on("error", (err) => {
    console.error("Gateway process error:", err.message);
    gatewayProcess = null;
  });
}

function stopGateway() {
  if (gatewayProcess && !gatewayProcess.killed) {
    gatewayProcess.kill("SIGTERM");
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
  let version = app.getVersion();

  // Try to check if gateway is responding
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
    const status = await getStatus();
    mainWindow.webContents.send("status-update", status);
    updateTray(status);
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(sendStatus, POLL_INTERVAL);
}

// ── Tray ───────────────────────────────────────────────────
function createTrayIcon(color) {
  const canvas = nativeImage.createEmpty();
  // Use a template image for macOS menu bar
  const size = 18;
  const img = nativeImage.createFromBuffer(
    createCircleBuffer(size, color),
    { width: size, height: size }
  );
  return img;
}

function createCircleBuffer(size, color) {
  // Simple PNG buffer for a colored circle (template icon)
  // For production, use actual .png icon files
  // This creates a minimal valid PNG
  const { createCanvas } = (() => {
    try { return require("canvas"); } catch { return { createCanvas: null }; }
  })();

  // Fallback: return empty buffer, Electron will use default
  return Buffer.alloc(0);
}

function updateTray(status) {
  if (!tray) return;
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
    { type: "separator" },
    {
      label: "Quit",
      click: () => { quitting = true; stopGateway(); app.quit(); },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Ayonix Gateway — ${statusText}`);
}

// ── Window ─────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 560,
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

      // Save credentials
      store.set("gateway_id", data.gateway_id);
      store.set("gateway_token", data.gateway_token);
      store.set("cloud_api_base", data.cloud_api_base);
      store.set("tenant_id", data.tenant_id);
      store.set("tenant_name", data.tenant_name || "");

      // Restart gateway with new credentials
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
        // Return last 200 lines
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
}

// ── LaunchAgent (auto-start) ───────────────────────────────
function installLaunchAgent() {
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
}

function removeLaunchAgent() {
  try { execSync(`launchctl unload "${LAUNCH_AGENT_PATH}"`); } catch {}
  try { fs.unlinkSync(LAUNCH_AGENT_PATH); } catch {}
}

// ── App lifecycle ──────────────────────────────────────────
app.on("ready", () => {
  setupIPC();

  // Create tray
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip("Ayonix Camera Gateway");
  tray.on("click", () => mainWindow?.show());

  createWindow();
  startPolling();

  // Auto-start gateway if paired
  if (store.get("gateway_id") && store.get("gateway_token")) {
    startGateway();
  }

  // First run: ask about auto-start
  if (!store.get("first_run_done")) {
    store.set("first_run_done", true);
    mainWindow?.webContents.once("did-finish-load", () => {
      mainWindow?.webContents.send("first-run");
    });
  }
});

app.on("activate", () => mainWindow?.show());

app.on("before-quit", () => { quitting = true; });

app.on("window-all-closed", (e) => {
  // Don't quit on macOS when window closes
  if (process.platform === "darwin") e?.preventDefault?.();
});

app.dock?.hide(); // Menu bar app, no dock icon
