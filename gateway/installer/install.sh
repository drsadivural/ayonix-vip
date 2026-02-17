#!/bin/bash
# ──────────────────────────────────────────────────────────────
# Ayonix Camera Gateway — Ubuntu 24.04 Installer
# ──────────────────────────────────────────────────────────────
set -euo pipefail

INSTALL_DIR="/opt/ayonix-gateway"
SERVICE_NAME="ayonix-gateway"
SERVICE_USER="ayonix-gateway"
VENV_DIR="$INSTALL_DIR/venv"

echo "╔══════════════════════════════════════════════════════╗"
echo "║    Ayonix Camera Gateway — Installer                ║"
echo "║    Target: Ubuntu 24.04                             ║"
echo "╚══════════════════════════════════════════════════════╝"
echo ""

# Check root
if [ "$EUID" -ne 0 ]; then
  echo "Please run as root: sudo bash install.sh"
  exit 1
fi

# ── 1. System dependencies ──────────────────────────────────
echo "→ Installing system dependencies..."
apt-get update -qq
apt-get install -y -qq python3 python3-venv python3-pip ffmpeg > /dev/null

# ── 2. Create service user ──────────────────────────────────
if ! id "$SERVICE_USER" &>/dev/null; then
  echo "→ Creating service user: $SERVICE_USER"
  useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

# ── 3. Install application ─────────────────────────────────
echo "→ Installing to $INSTALL_DIR..."
mkdir -p "$INSTALL_DIR"

# Copy gateway service code
cp -r "$(dirname "$0")/../service" "$INSTALL_DIR/service"
cp "$(dirname "$0")/../requirements.txt" "$INSTALL_DIR/requirements.txt"

# Create Python venv and install deps
echo "→ Setting up Python environment..."
python3 -m venv "$VENV_DIR"
"$VENV_DIR/bin/pip" install --quiet --upgrade pip
"$VENV_DIR/bin/pip" install --quiet -r "$INSTALL_DIR/requirements.txt"

# ── 4. Build and install Gateway UI ─────────────────────────
if [ -d "$(dirname "$0")/../ui" ]; then
  echo "→ Building Gateway Web UI..."
  if command -v npm &>/dev/null; then
    cd "$(dirname "$0")/../ui"
    npm install --silent
    npm run build
    mkdir -p "$INSTALL_DIR/ui-dist"
    cp -r dist/* "$INSTALL_DIR/ui-dist/"
    cd -
  else
    echo "  ⚠ npm not found — skipping UI build. Install Node.js 20+ to build the web UI."
  fi
fi

# ── 5. Create config directory ──────────────────────────────
CONF_DIR="/home/$SERVICE_USER/.ayonix-gateway"
mkdir -p "$CONF_DIR"
chown -R "$SERVICE_USER":"$SERVICE_USER" "$CONF_DIR" 2>/dev/null || true

# ── 6. Install systemd service ─────────────────────────────
echo "→ Installing systemd service..."
cat > "/etc/systemd/system/${SERVICE_NAME}.service" << EOF
[Unit]
Description=Ayonix Camera Gateway Service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$INSTALL_DIR
ExecStart=$VENV_DIR/bin/python -m service.main
Restart=always
RestartSec=5
Environment=HOME=/home/$SERVICE_USER
Environment=PYTHONPATH=$INSTALL_DIR

# Security hardening
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$CONF_DIR $INSTALL_DIR
PrivateTmp=true

# Logging
StandardOutput=journal
StandardError=journal
SyslogIdentifier=$SERVICE_NAME

[Install]
WantedBy=multi-user.target
EOF

# ── 7. Set permissions ──────────────────────────────────────
chown -R "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR"

# ── 8. Enable and start ────────────────────────────────────
systemctl daemon-reload
systemctl enable "$SERVICE_NAME"
systemctl start "$SERVICE_NAME"

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║  ✓ Installation complete!                           ║"
echo "║                                                     ║"
echo "║  Service: systemctl status $SERVICE_NAME            ║"
echo "║  Logs:    journalctl -u $SERVICE_NAME -f            ║"
echo "║  Web UI:  http://127.0.0.1:17610 (if UI was built) ║"
echo "║  Config:  $CONF_DIR/config.json                     ║"
echo "║                                                     ║"
echo "║  Next: Open the Web UI and enter a pairing code     ║"
echo "║  from your Ayonix FRS dashboard.                    ║"
echo "╚══════════════════════════════════════════════════════╝"
