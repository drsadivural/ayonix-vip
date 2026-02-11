const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gateway", {
  getStatus: () => ipcRenderer.invoke("get-status"),
  startGateway: () => ipcRenderer.invoke("start-gateway"),
  stopGateway: () => ipcRenderer.invoke("stop-gateway"),
  pair: (code) => ipcRenderer.invoke("pair", code),
  unpair: () => ipcRenderer.invoke("unpair"),
  getLogs: () => ipcRenderer.invoke("get-logs"),
  copyLogPath: () => ipcRenderer.invoke("copy-log-path"),
  openPortal: () => ipcRenderer.invoke("open-portal"),
  getAutostart: () => ipcRenderer.invoke("get-autostart"),
  setAutostart: (enabled) => ipcRenderer.invoke("set-autostart", enabled),

  // New diagnostic APIs
  getDiagnostics: () => ipcRenderer.invoke("get-diagnostics"),
  copyDiagnostics: () => ipcRenderer.invoke("copy-diagnostics"),
  openLogFolder: () => ipcRenderer.invoke("open-log-folder"),
  getStartupLogs: () => ipcRenderer.invoke("get-startup-logs"),

  onStatusUpdate: (cb) => ipcRenderer.on("status-update", (_e, data) => cb(data)),
  onShowPair: (cb) => ipcRenderer.on("show-pair", () => cb()),
  onShowLogs: (cb) => ipcRenderer.on("show-logs", () => cb()),
  onFirstRun: (cb) => ipcRenderer.on("first-run", () => cb()),
  onShowDiagnostics: (cb) => ipcRenderer.on("show-diagnostics", () => cb()),
  onDiagnosticsData: (cb) => ipcRenderer.on("diagnostics-data", (_e, data) => cb(data)),
  onDmgWarning: (cb) => ipcRenderer.on("dmg-warning", () => cb()),
  onStartupError: (cb) => ipcRenderer.on("startup-error", (_e, data) => cb(data)),
});
