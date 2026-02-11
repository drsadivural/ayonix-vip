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

  onStatusUpdate: (cb) => ipcRenderer.on("status-update", (_e, data) => cb(data)),
  onShowPair: (cb) => ipcRenderer.on("show-pair", () => cb()),
  onShowLogs: (cb) => ipcRenderer.on("show-logs", () => cb()),
  onFirstRun: (cb) => ipcRenderer.on("first-run", () => cb()),
});
