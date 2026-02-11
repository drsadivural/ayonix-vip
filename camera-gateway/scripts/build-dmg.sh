#!/usr/bin/env bash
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
mkdir -p "$DIST/release" "$DIST"

# ── Step 1: Build gateway binaries with pkg (DETERMINISTIC NAMES) ────────────────
echo "→ Building gateway binaries with pkg..."
cd "$ROOT"

# Ensure pkg is available (uses npx)
# Force outputs so downstream scripts can rely on exact filenames
npx pkg index.js --targets node18-macos-x64   --output "$DIST/gateway-macos-x64"   --compress GZip
npx pkg index.js --targets node18-macos-arm64 --output "$DIST/gateway-macos-arm64" --compress GZip

chmod +x "$DIST/gateway-macos-x64" "$DIST/gateway-macos-arm64" || true

echo "→ Gateway binaries:"
ls -lah "$DIST/gateway-macos-"*

# ── Step 2: Build Electron app ─────────────────────────────
echo "→ Installing Electron dependencies..."
cd "$ROOT/ui-mac"
npm ci

# Set version in ui-mac/package.json
node -e "
  const fs = require('fs');
  const p = require('path');
  const file = p.join(process.cwd(), 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file,'utf8'));
  pkg.version = '${VERSION}';
  fs.writeFileSync(file, JSON.stringify(pkg, null, 2));
"

echo "→ Building Electron DMG..."
# Build a universal DMG; disable codesign auto discovery so it works without signing creds
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg --universal

# ── Step 3: Copy/Rename DMG into dist/release ─────────────
cd "$ROOT"
ELECTRON_DMG="$(ls "$DIST/electron/"*.dmg 2>/dev/null | head -1 || true)"
if [ -z "$ELECTRON_DMG" ]; then
  echo "ERROR: No DMG found in $DIST/electron/"
  echo "Directory listing:"
  ls -R "$DIST" || true
  exit 1
fi

cp "$ELECTRON_DMG" "$DIST/release/$DMG_NAME"

# ── Step 4: SHA256 ─────────────────────────────────────────
if command -v shasum &>/dev/null; then
  SHA="$(shasum -a 256 "$DIST/release/$DMG_NAME" | awk '{print $1}')"
else
  SHA="$(sha256sum "$DIST/release/$DMG_NAME" | awk '{print $1}')"
fi

echo "$SHA" > "$DIST/release/$DMG_NAME.sha256"

echo "=== DMG built ==="
echo "  File: $DIST/release/$DMG_NAME"
echo "  SHA256: $SHA"

