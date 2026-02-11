#!/bin/bash
# Build macOS DMG for Ayonix Camera Gateway (Electron app + pkg'd gateway binary)
# Usage: ./scripts/build-dmg.sh [VERSION]
set -euo pipefail

VERSION="${1:-1.0.0}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
DMG_NAME="AyonixCameraGateway-${VERSION}.dmg"

echo "=== Building Ayonix Camera Gateway v${VERSION} DMG (Electron) ==="

# Clean
rm -rf "$DIST/release" "$DIST/electron"
mkdir -p "$DIST/release"

# ── Step 1: Build gateway binaries with pkg ────────────────
echo "→ Building gateway binaries with pkg..."
cd "$ROOT"
npx pkg index.js \
  --targets node18-macos-x64,node18-macos-arm64 \
  --out-path "$DIST" \
  --compress GZip

# Rename to expected names
mv "$DIST/index-macos-x64" "$DIST/gateway-macos-x64" 2>/dev/null || true
mv "$DIST/index-macos-arm64" "$DIST/gateway-macos-arm64" 2>/dev/null || true
mv "$DIST/index-macos" "$DIST/gateway-macos-x64" 2>/dev/null || true
chmod +x "$DIST/gateway-macos-x64" "$DIST/gateway-macos-arm64" 2>/dev/null || true

echo "→ Gateway binaries:"
ls -lah "$DIST"/gateway-macos-* 2>/dev/null || echo "⚠ Some binaries missing"

# ── Step 2: Build Electron app ─────────────────────────────
echo "→ Installing Electron dependencies..."
cd "$ROOT/ui-mac"
npm ci

# Set version
node -e "
  const fs = require('fs');
  const pkg = JSON.parse(fs.readFileSync('package.json','utf8'));
  pkg.version = '${VERSION}';
  fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));
"

echo "→ Building Electron DMG..."
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg --universal

# ── Step 3: Rename DMG ─────────────────────────────────────
cd "$ROOT"
ELECTRON_DMG=$(ls "$DIST/electron/"*.dmg 2>/dev/null | head -1)
if [ -z "$ELECTRON_DMG" ]; then
  echo "ERROR: No DMG found in dist/electron/"
  ls -R "$DIST/" || true
  exit 1
fi

cp "$ELECTRON_DMG" "$DIST/release/${DMG_NAME}"

# ── Step 4: SHA256 ─────────────────────────────────────────
if command -v shasum &>/dev/null; then
  SHA=$(shasum -a 256 "$DIST/release/${DMG_NAME}" | awk '{print $1}')
else
  SHA=$(sha256sum "$DIST/release/${DMG_NAME}" | awk '{print $1}')
fi

echo "${SHA}" > "$DIST/release/${DMG_NAME}.sha256"

echo "=== DMG built ==="
echo "  File: $DIST/release/${DMG_NAME}"
echo "  SHA256: ${SHA}"
