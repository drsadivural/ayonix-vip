#!/bin/bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS — Docker Installer for Ubuntu 24.04
# Usage:  sudo bash install.sh
# ──────────────────────────────────────────────────────────────
set -euo pipefail

echo "╔══════════════════════════════════════════════════════╗"
echo "║    Ayonix FRS — Docker Installer                    ║"
echo "║    Target: Ubuntu 24.04                             ║"
echo "╚══════════════════════════════════════════════════════╝"
echo ""

# ── Check root ──────────────────────────────────────────────
if [ "$EUID" -ne 0 ]; then
  echo "Please run as root: sudo bash install.sh"
  exit 1
fi

# ── 1. Install Docker if missing ────────────────────────────
if ! command -v docker &>/dev/null; then
  echo "→ Installing Docker..."
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg lsb-release > /dev/null

  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | \
    gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg

  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
    https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" > \
    /etc/apt/sources.list.d/docker.list

  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin > /dev/null
  systemctl enable docker
  systemctl start docker
  echo "  ✓ Docker installed"
else
  echo "  ✓ Docker already installed"
fi

# ── 2. Add current user to docker group ─────────────────────
REAL_USER="${SUDO_USER:-$USER}"
if [ "$REAL_USER" != "root" ]; then
  usermod -aG docker "$REAL_USER" 2>/dev/null || true
  echo "  ✓ Added $REAL_USER to docker group (re-login to take effect)"
fi

# ── 3. Create .env if missing ──────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ ! -f "$SCRIPT_DIR/.env" ]; then
  cp "$SCRIPT_DIR/.env.example" "$SCRIPT_DIR/.env"
  echo ""
  echo "  ⚠  Created .env from template."
  echo "     Edit $SCRIPT_DIR/.env with your credentials before starting."
  echo ""
fi

# ── 4. Build and start ─────────────────────────────────────
echo "→ Building Docker images..."
cd "$SCRIPT_DIR"
docker compose build

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║  ✓ Installation complete!                           ║"
echo "║                                                     ║"
echo "║  Next steps:                                        ║"
echo "║                                                     ║"
echo "║  1. Edit the .env file with your credentials:       ║"
echo "║     nano $SCRIPT_DIR/.env                           ║"
echo "║                                                     ║"
echo "║  2. Pair the gateway (get code from FRS dashboard): ║"
echo "║     cd $SCRIPT_DIR                                  ║"
echo "║     docker compose run --rm camera-gateway \\        ║"
echo "║       node pair.js --code YOUR_PAIRING_CODE         ║"
echo "║                                                     ║"
echo "║  3. Start all services:                             ║"
echo "║     docker compose up -d                            ║"
echo "║                                                     ║"
echo "║  4. Check status:                                   ║"
echo "║     docker compose ps                               ║"
echo "║     docker compose logs -f                          ║"
echo "║                                                     ║"
echo "║  GPU support (optional):                            ║"
echo "║     docker compose -f docker-compose.yml \\          ║"
echo "║       -f docker-compose.gpu.yml up -d               ║"
echo "╚══════════════════════════════════════════════════════╝"
