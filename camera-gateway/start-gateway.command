#!/bin/bash
# Ayonix Camera Gateway — double-click to start
# This script detects the architecture and launches the correct binary.

DIR="$(cd "$(dirname "$0")" && pwd)"
ARCH="$(uname -m)"

if [ "$ARCH" = "arm64" ]; then
  BIN="$DIR/ayonix-camera-gateway-macos-arm64"
else
  BIN="$DIR/ayonix-camera-gateway-macos-x64"
fi

if [ ! -f "$BIN" ]; then
  echo "ERROR: Binary not found at $BIN"
  echo "Please ensure you copied the gateway files correctly."
  read -p "Press Enter to close..."
  exit 1
fi

chmod +x "$BIN"

echo "============================================"
echo "  Ayonix Camera Gateway"
echo "============================================"
echo ""
echo "Before first run, set these environment variables:"
echo "  export GATEWAY_ID=<your-gateway-id>"
echo "  export GATEWAY_TOKEN=<your-gateway-token>"
echo "  export CLOUD_API_BASE=<your-cloud-api-url>"
echo ""
echo "Or run:  node pair.js --code <PAIRING_CODE>"
echo "============================================"
echo ""

exec "$BIN"
