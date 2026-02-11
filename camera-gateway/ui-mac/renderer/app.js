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

// ── State ──────────────────────────────────────────────────
let currentStatus = {};

function updateUI(status) {
  currentStatus = status;

  // Status indicator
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

  // Pair status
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

  // Toggle button
  if (status.running) {
    toggleIcon.textContent = "⏹";
    toggleLabel.textContent = "Stop Gateway";
  } else {
    toggleIcon.textContent = "▶";
    toggleLabel.textContent = "Start Gateway";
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

// ── Init ───────────────────────────────────────────────────
(async () => {
  const status = await window.gateway.getStatus();
  updateUI(status);
})();
