#!/bin/bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS — Offline Installer for Ubuntu 24.04
# Usage:  sudo bash install-offline.sh
#
# Prerequisites:
#   - Docker must already be installed (air-gapped: load images from tarball)
#   - Model files must be in docker/models/arcface/
# ──────────────────────────────────────────────────────────────
set -euo pipefail

echo "╔══════════════════════════════════════════════════════╗"
echo "║    Ayonix FRS — Offline Installer                   ║"
echo "║    Target: Ubuntu 24.04 (Air-Gapped)                ║"
echo "╚══════════════════════════════════════════════════════╝"
echo ""

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MODELS_DIR="$SCRIPT_DIR/models/arcface"

# ── Check root ──────────────────────────────────────────────
if [ "$EUID" -ne 0 ]; then
  echo "Please run as root: sudo bash install-offline.sh"
  exit 1
fi

# ── Check Docker ────────────────────────────────────────────
if ! command -v docker &>/dev/null; then
  echo "❌ Docker not found."
  echo "   For air-gapped install, pre-install Docker or load from tarball."
  echo "   On a connected machine: sudo bash install.sh (uses online installer)"
  exit 1
fi
echo "  ✓ Docker found: $(docker --version)"

# ── Check model files ──────────────────────────────────────
echo ""
echo "→ Checking model files in $MODELS_DIR..."
mkdir -p "$MODELS_DIR"

# Yandex Disk public links provided by Ayonix for offline installs.
# Format: <filename>|<yandex public url>
YANDEX_MODELS=(
  "det_10g.onnx|https://disk.yandex.com/d/2TZZOB5P7UGuEA"
  "2d106det.onnx|https://disk.yandex.com/d/_8ss7GStU-KXbQ"
  "w600k_r50.onnx|https://disk.yandex.com/d/_8ss7GStU-KXbQ"
)

download_from_yandex() {
  local out="$1"
  local public_url="$2"
  local api="https://cloud-api.yandex.net/v1/disk/public/resources/download?public_key=${public_url}"
  echo "    ↻ Resolving Yandex Disk link..."
  local href
  href=$(curl -fsSL "$api" | sed -n 's/.*"href"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)
  if [ -z "$href" ]; then
    echo "    ✗ Could not resolve direct download URL from Yandex Disk."
    return 1
  fi
  echo "    ↓ Downloading $(basename "$out")..."
  curl -fL --retry 3 --retry-delay 2 -o "$out.part" "$href" || return 1
  mv "$out.part" "$out"
}

MISSING=0
for model in det_10g.onnx 2d106det.onnx w600k_r50.onnx; do
  if [ -f "$MODELS_DIR/$model" ]; then
    SIZE=$(du -h "$MODELS_DIR/$model" | cut -f1)
    echo "  ✓ $model ($SIZE)"
  else
    echo "  ⚠  Missing: $model — attempting auto-download from Yandex Disk"
    url=""
    for entry in "${YANDEX_MODELS[@]}"; do
      name="${entry%%|*}"
      link="${entry##*|}"
      if [ "$name" = "$model" ]; then url="$link"; break; fi
    done
    if [ -n "$url" ] && download_from_yandex "$MODELS_DIR/$model" "$url"; then
      SIZE=$(du -h "$MODELS_DIR/$model" | cut -f1)
      echo "  ✓ $model ($SIZE) downloaded"
    else
      echo "  ❌ Failed to download: $model"
      MISSING=1
    fi
  fi
done

if [ "$MISSING" -eq 1 ]; then
  echo ""
  echo "❌ One or more model files could not be downloaded automatically."
  echo "   Download manually (see docker/models/arcface/README.md) and place into:"
  echo "     $MODELS_DIR"
  exit 1
fi

# ── Create .env if needed ──────────────────────────────────
if [ ! -f "$SCRIPT_DIR/.env" ]; then
  cp "$SCRIPT_DIR/.env.offline" "$SCRIPT_DIR/.env"
  echo ""
  echo "  ✓ Created .env from offline template"
fi

# ── Generate the shared API key if it is still blank ───────
# The inference server and the UI's nginx proxy must agree on this; compose
# refuses to start without it. Generating it here keeps the scripted install a
# single step while still giving every deployment its own key.
if ! grep -qE '^AYONIX_API_KEY=.+' "$SCRIPT_DIR/.env"; then
  if command -v openssl &>/dev/null; then
    GENERATED_KEY="$(openssl rand -base64 32 | tr -d '\n')"
  else
    GENERATED_KEY="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
  fi
  # Replace the empty assignment, or append if the key is absent entirely.
  if grep -qE '^AYONIX_API_KEY=' "$SCRIPT_DIR/.env"; then
    sed -i "s|^AYONIX_API_KEY=.*|AYONIX_API_KEY=${GENERATED_KEY}|" "$SCRIPT_DIR/.env"
  else
    echo "AYONIX_API_KEY=${GENERATED_KEY}" >> "$SCRIPT_DIR/.env"
  fi
  chmod 600 "$SCRIPT_DIR/.env"
  echo "  ✓ Generated AYONIX_API_KEY (stored in docker/.env)"
fi

# ── Check for GPU ──────────────────────────────────────────
GPU_COMPOSE=""
if command -v nvidia-smi &>/dev/null; then
  echo ""
  echo "  ✓ NVIDIA GPU detected"
  read -p "  → Enable GPU acceleration? [Y/n]: " GPU_ANSWER
  if [ "${GPU_ANSWER,,}" != "n" ]; then
    GPU_COMPOSE="-f docker-compose.offline-gpu.yml"
    sed -i 's/GPU_ENABLED=false/GPU_ENABLED=true/' "$SCRIPT_DIR/.env"
    echo "  ✓ GPU enabled"
  fi
fi

# ── Build and start ────────────────────────────────────────
echo ""
echo "→ Building Docker images (offline)..."
cd "$SCRIPT_DIR"

if [ -n "$GPU_COMPOSE" ]; then
  docker compose -f docker-compose.offline.yml $GPU_COMPOSE build
  docker compose -f docker-compose.offline.yml $GPU_COMPOSE up -d
else
  docker compose -f docker-compose.offline.yml build
  docker compose -f docker-compose.offline.yml up -d
fi

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║  ✓ Offline installation complete!                   ║"
echo "║                                                     ║"
echo "║  Access the app:                                    ║"
echo "║    Frontend:  http://localhost:8080                  ║"
echo "║    API:       http://localhost:8100                  ║"
echo "║    Health:    http://localhost:8100/health           ║"
echo "║                                                     ║"
echo "║  Manage:                                            ║"
echo "║    docker compose -f docker-compose.offline.yml ps  ║"
echo "║    docker compose -f docker-compose.offline.yml     ║"
echo "║      logs -f                                        ║"
echo "║                                                     ║"
echo "║  ⚠  No internet required. All data stays local.    ║"
echo "╚══════════════════════════════════════════════════════╝"
