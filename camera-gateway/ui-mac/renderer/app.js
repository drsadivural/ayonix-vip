// ── DOM refs ───────────────────────────────────────────────
const statusDot = document.getElementById("status-dot");
const statusLabel = document.getElementById("status-label");
const statusDetail = document.getElementById("status-detail");
const versionLabel = document.getElementById("version-label");
const pairStatus = document.getElementById("pair-section").querySelector(".pair-status");
const pairIcon = document.getElementById("pair-icon");
const pairText = document.getElementById("pair-text");
const pairForm = document.getElementById("pair-form");
const pairInput = document.getElementById("pair-input");
const pairSubmit = document.getElementById("pair-submit");
const pairCancel = document.getElementById("pair-cancel");
const pairError = document.getElementById("pair-error");
const btnToggle = document.getElementById("btn-toggle-gateway");
const toggleIcon = document.getElementById("toggle-icon");
const toggleLabel = document.getElementById("toggle-label");
const btnPairAction = document.getElementById("btn-pair-action");
const pairActionLabel = document.getElementById("pair-action-label");
const btnPortal = document.getElementById("btn-portal");
const btnLogs = document.getElementById("btn-logs");
const logsPanel = document.getElementById("logs-panel");
const logsContent = document.getElementById("logs-content");
const btnCopyLogs = document.getElementById("btn-copy-logs");
const btnCloseLogs = document.getElementById("btn-close-logs");
const autostartCheck = document.getElementById("autostart-check");
const firstRunOverlay = document.getElementById("first-run-overlay");
const firstRunYes = document.getElementById("first-run-yes");
const firstRunNo = document.getElementById("first-run-no");

// Diagnostics refs
const btnDiagnostics = document.getElementById("btn-diagnostics");
const diagPanel = document.getElementById("diag-panel");
const diagGrid = document.getElementById("diag-grid");
const diagStartupLogs = document.getElementById("diag-startup-logs");
const btnCopyDiag = document.getElementById("btn-copy-diag");
const btnOpenLogFolder = document.getElementById("btn-open-log-folder");
const btnRefreshDiag = document.getElementById("btn-refresh-diag");
const btnCloseDiag = document.getElementById("btn-close-diag");

// DMG warning refs
const dmgWarningOverlay = document.getElementById("dmg-warning-overlay");
const dmgContinue = document.getElementById("dmg-continue");
const dmgQuit = document.getElementById("dmg-quit");

// Startup error refs
const startupErrorOverlay = document.getElementById("startup-error-overlay");
const startupErrorMsg = document.getElementById("startup-error-msg");
const startupErrorSuggestion = document.getElementById("startup-error-suggestion");
const startupErrorDiag = document.getElementById("startup-error-diag");
const startupErrorClose = document.getElementById("startup-error-close");

// ── State ──────────────────────────────────────────────────
let currentStatus = {};

function updateUI(status) {
  currentStatus = status;

  statusDot.className = "status-indicator";
  if (status.running && status.online) {
    statusDot.classList.add("online");
    statusLabel.textContent = "Online";
    statusDetail.textContent = "Gateway is running and connected";
  } else if (status.running) {
    statusDot.classList.add("running");
    statusLabel.textContent = "Starting...";
    statusDetail.textContent = "Gateway process is running";
  } else {
    statusDot.classList.add("offline");
    statusLabel.textContent = "Stopped";
    statusDetail.textContent = "Gateway is not running";
  }

  versionLabel.textContent = `v${status.version || "1.0.0"}`;

  if (status.paired) {
    pairStatus.classList.add("paired");
    pairIcon.textContent = "✅";
    pairText.textContent = `Paired: ${status.tenantName || status.gatewayId}`;
    pairActionLabel.textContent = "Re-pair Gateway";
  } else {
    pairStatus.classList.remove("paired");
    pairIcon.textContent = "🔗";
    pairText.textContent = "Not paired";
    pairActionLabel.textContent = "Pair Gateway";
  }

  if (status.running) {
    toggleIcon.textContent = "⏹";
    toggleLabel.textContent = "Stop Gateway";
  } else {
    toggleIcon.textContent = "▶";
    toggleLabel.textContent = "Start Gateway";
  }
}

// ── Diagnostics rendering ──────────────────────────────────
function renderDiagnostics(diag) {
  const rows = [
    { label: "App Version", value: diag.app?.version || "—", status: "ok" },
    { label: "Packaged", value: diag.app?.isPackaged ? "Yes" : "No (dev)", status: diag.app?.isPackaged ? "ok" : "warn" },
    { label: "macOS Version", value: diag.system?.macosVersion || "—", status: "ok" },
    { label: "CPU Architecture", value: diag.system?.arch || "—", status: "ok" },
    { label: "CPU Model", value: diag.system?.cpuModel || "—", status: "ok" },
    {
      label: "App Location",
      value: diag.location?.isRunningFromDMG ? "⚠️ Running from DMG" :
             diag.location?.isRunningFromApplications ? "✅ Applications" :
             diag.location?.appPath || "—",
      status: diag.location?.isRunningFromDMG ? "error" : "ok"
    },
    {
      label: "Code Signing",
      value: diag.signing?.status === "valid" ? "✅ Valid" :
             diag.signing?.status === "dev-mode" ? "⚠️ Dev mode" :
             "❌ Invalid",
      status: diag.signing?.status === "valid" ? "ok" : diag.signing?.status === "dev-mode" ? "warn" : "error"
    },
    {
      label: "Gateway Binary",
      value: diag.gatewayBinary?.exists ? "✅ Found" : "❌ Missing",
      status: diag.gatewayBinary?.exists ? "ok" : "error"
    },
    { label: "Binary Arch", value: diag.gatewayBinary?.arch || "—", status: "ok" },
    { label: "App Path", value: diag.app?.path || "—", status: "ok" },
  ];

  diagGrid.innerHTML = rows.map(r => `
    <div class="diag-row ${r.status}">
      <span class="diag-label">${r.label}</span>
      <span class="diag-value">${r.value}</span>
    </div>
  `).join("");
}

async function loadDiagnostics() {
  try {
    const [diag, logs] = await Promise.all([
      window.gateway.getDiagnostics(),
      window.gateway.getStartupLogs(),
    ]);
    renderDiagnostics(diag);
    diagStartupLogs.textContent = logs;
  } catch (e) {
    diagGrid.innerHTML = `<div class="diag-row error"><span class="diag-label">Error</span><span class="diag-value">${e.message}</span></div>`;
  }
}

// ── Event listeners ────────────────────────────────────────
btnToggle.addEventListener("click", async () => {
  if (currentStatus.running) {
    await window.gateway.stopGateway();
  } else {
    await window.gateway.startGateway();
  }
  setTimeout(async () => updateUI(await window.gateway.getStatus()), 1000);
});

btnPairAction.addEventListener("click", () => {
  pairForm.style.display = "block";
  pairInput.value = "";
  pairError.style.display = "none";
  pairInput.focus();
});

pairCancel.addEventListener("click", () => {
  pairForm.style.display = "none";
});

pairSubmit.addEventListener("click", async () => {
  const code = pairInput.value.trim();
  if (!code) return;

  pairSubmit.disabled = true;
  pairSubmit.textContent = "Pairing...";
  pairError.style.display = "none";

  const result = await window.gateway.pair(code);

  pairSubmit.disabled = false;
  pairSubmit.textContent = "Pair";

  if (result.success) {
    pairForm.style.display = "none";
    setTimeout(async () => updateUI(await window.gateway.getStatus()), 1500);
  } else {
    pairError.textContent = result.error || "Pairing failed";
    pairError.style.display = "block";
  }
});

pairInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") pairSubmit.click();
  if (e.key === "Escape") pairCancel.click();
});

btnPortal.addEventListener("click", () => window.gateway.openPortal());

btnLogs.addEventListener("click", async () => {
  logsPanel.style.display = "block";
  diagPanel.style.display = "none";
  logsContent.textContent = "Loading...";
  const logs = await window.gateway.getLogs();
  logsContent.textContent = logs;
  logsContent.scrollTop = logsContent.scrollHeight;
});

btnCloseLogs.addEventListener("click", () => {
  logsPanel.style.display = "none";
});

btnCopyLogs.addEventListener("click", async () => {
  const path = await window.gateway.copyLogPath();
  btnCopyLogs.textContent = "Copied!";
  setTimeout(() => { btnCopyLogs.textContent = "Copy Path"; }, 2000);
});

// Diagnostics buttons
btnDiagnostics.addEventListener("click", async () => {
  diagPanel.style.display = "block";
  logsPanel.style.display = "none";
  await loadDiagnostics();
});

btnCloseDiag.addEventListener("click", () => {
  diagPanel.style.display = "none";
});

btnCopyDiag.addEventListener("click", async () => {
  await window.gateway.copyDiagnostics();
  btnCopyDiag.textContent = "Copied!";
  setTimeout(() => { btnCopyDiag.textContent = "Copy All"; }, 2000);
});

btnOpenLogFolder.addEventListener("click", () => {
  window.gateway.openLogFolder();
});

btnRefreshDiag.addEventListener("click", () => {
  loadDiagnostics();
});

// DMG warning handlers
dmgContinue.addEventListener("click", () => {
  dmgWarningOverlay.style.display = "none";
});
dmgQuit.addEventListener("click", () => {
  window.close();
});

// Startup error handlers
startupErrorDiag.addEventListener("click", async () => {
  startupErrorOverlay.style.display = "none";
  diagPanel.style.display = "block";
  await loadDiagnostics();
});
startupErrorClose.addEventListener("click", () => {
  startupErrorOverlay.style.display = "none";
});

// Autostart
(async () => {
  autostartCheck.checked = await window.gateway.getAutostart();
})();
autostartCheck.addEventListener("change", () => {
  window.gateway.setAutostart(autostartCheck.checked);
});

// First-run dialog
firstRunYes.addEventListener("click", async () => {
  await window.gateway.setAutostart(true);
  autostartCheck.checked = true;
  firstRunOverlay.style.display = "none";
});
firstRunNo.addEventListener("click", () => {
  firstRunOverlay.style.display = "none";
});

// ── IPC listeners ──────────────────────────────────────────
window.gateway.onStatusUpdate(updateUI);
window.gateway.onShowPair(() => {
  pairForm.style.display = "block";
  pairInput.focus();
});
window.gateway.onShowLogs(async () => {
  logsPanel.style.display = "block";
  logsContent.textContent = await window.gateway.getLogs();
});
window.gateway.onFirstRun(() => {
  firstRunOverlay.style.display = "flex";
});
window.gateway.onShowDiagnostics(async () => {
  diagPanel.style.display = "block";
  await loadDiagnostics();
});
window.gateway.onDiagnosticsData((data) => {
  renderDiagnostics(data);
});
window.gateway.onDmgWarning(() => {
  dmgWarningOverlay.style.display = "flex";
});
window.gateway.onStartupError((data) => {
  startupErrorMsg.textContent = data.error || "Unknown error";
  startupErrorSuggestion.textContent = data.suggestion || "";
  startupErrorOverlay.style.display = "flex";
});

// ── Init ───────────────────────────────────────────────────
(async () => {
  const status = await window.gateway.getStatus();
  updateUI(status);
})();
