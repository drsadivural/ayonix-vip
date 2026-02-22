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
MISSING=0
for model in det_10g.onnx 2d106det.onnx w600k_r50.onnx; do
  if [ -f "$MODELS_DIR/$model" ]; then
    SIZE=$(du -h "$MODELS_DIR/$model" | cut -f1)
    echo "  ✓ $model ($SIZE)"
  else
    echo "  ❌ Missing: $model"
    MISSING=1
  fi
done

if [ "$MISSING" -eq 1 ]; then
  echo ""
  echo "❌ Model files missing. See docker/models/arcface/README.md for download instructions."
  echo "   Download models on a connected machine, then copy to this directory."
  exit 1
fi

# ── Create .env if needed ──────────────────────────────────
if [ ! -f "$SCRIPT_DIR/.env" ]; then
  cp "$SCRIPT_DIR/.env.offline" "$SCRIPT_DIR/.env"
  echo ""
  echo "  ✓ Created .env from offline template"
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
