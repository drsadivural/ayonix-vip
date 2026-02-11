#!/bin/bash
# Build macOS DMG for Ayonix Camera Gateway (Node.js version)
# Usage: ./scripts/build-dmg.sh [VERSION]
# Requires: pkg, create-dmg (brew install create-dmg)

set -euo pipefail

VERSION="${1:-1.0.0}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
DMG_STAGE="$DIST/dmg-stage/AyonixCameraGateway"
DMG_NAME="AyonixCameraGateway-${VERSION}.dmg"

echo "=== Building Ayonix Camera Gateway v${VERSION} DMG ==="

# Clean
rm -rf "$DIST/dmg-stage" "$DIST/$DMG_NAME"
mkdir -p "$DMG_STAGE"

# Build binaries with pkg
echo "→ Building macOS binaries with pkg..."
npx pkg index.js \
  --targets node18-macos-x64,node18-macos-arm64 \
  --out-path "$DIST" \
  --compress GZip

# Rename binaries to our naming convention
mv "$DIST/index-macos-x64" "$DIST/ayonix-camera-gateway-macos-x64" 2>/dev/null || true
mv "$DIST/index-macos-arm64" "$DIST/ayonix-camera-gateway-macos-arm64" 2>/dev/null || true
# pkg may also name them index-macos
mv "$DIST/index-macos" "$DIST/ayonix-camera-gateway-macos-x64" 2>/dev/null || true

# Copy files into DMG staging area
echo "→ Staging DMG contents..."
cp "$DIST/ayonix-camera-gateway-macos-x64" "$DMG_STAGE/" 2>/dev/null || echo "⚠ x64 binary not found"
cp "$DIST/ayonix-camera-gateway-macos-arm64" "$DMG_STAGE/" 2>/dev/null || echo "⚠ arm64 binary not found"
cp "$ROOT/start-gateway.command" "$DMG_STAGE/"
cp "$ROOT/README-mac.txt" "$DMG_STAGE/"
chmod +x "$DMG_STAGE/start-gateway.command"
chmod +x "$DMG_STAGE/ayonix-camera-gateway-macos-"* 2>/dev/null || true

# Create DMG
echo "→ Creating DMG..."
if command -v create-dmg &>/dev/null; then
  create-dmg \
    --volname "Ayonix Camera Gateway" \
    --window-pos 200 120 \
    --window-size 600 400 \
    --icon-size 80 \
    --no-internet-enable \
    "$DIST/$DMG_NAME" \
    "$DIST/dmg-stage/AyonixCameraGateway/" \
    || true
  # create-dmg exits 2 on "no icon" which is fine
  if [ ! -f "$DIST/$DMG_NAME" ]; then
    echo "→ Falling back to hdiutil..."
    hdiutil create -volname "Ayonix Camera Gateway" \
      -srcfolder "$DIST/dmg-stage/AyonixCameraGateway/" \
      -ov -format UDZO "$DIST/$DMG_NAME"
  fi
else
  hdiutil create -volname "Ayonix Camera Gateway" \
    -srcfolder "$DIST/dmg-stage/AyonixCameraGateway/" \
    -ov -format UDZO "$DIST/$DMG_NAME"
fi

# SHA256
SHA=$(shasum -a 256 "$DIST/$DMG_NAME" | awk '{print $1}')
echo "$SHA" > "$DIST/$DMG_NAME.sha256"

echo "=== DMG built ==="
echo "  File: $DIST/$DMG_NAME"
echo "  SHA256: $SHA"
