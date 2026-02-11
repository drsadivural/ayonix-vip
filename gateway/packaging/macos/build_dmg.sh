#!/bin/bash
# Build macOS .dmg for Ayonix Camera Gateway
# Prerequisites: macOS, Python 3.11+, pyinstaller, create-dmg (brew install create-dmg)

set -euo pipefail

VERSION="${1:-1.0.0}"
GATEWAY_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
DIST_DIR="$GATEWAY_DIR/dist/macos"
APP_NAME="Ayonix Camera Gateway"

echo "=== Building Ayonix Camera Gateway v${VERSION} for macOS ==="

# Clean
rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"

# Build service binary
echo "→ Building service..."
cd "$GATEWAY_DIR"
pyinstaller packaging/pyinstaller/service.spec --distpath "$DIST_DIR/payload" --workpath "$DIST_DIR/build" -y

# Build tray binary
echo "→ Building tray app..."
pyinstaller packaging/pyinstaller/tray.spec --distpath "$DIST_DIR/payload" --workpath "$DIST_DIR/build" -y

# Create .app bundle structure
APP_DIR="$DIST_DIR/$APP_NAME.app"
mkdir -p "$APP_DIR/Contents/MacOS"
mkdir -p "$APP_DIR/Contents/Resources"
mkdir -p "$APP_DIR/Contents/Helpers"

# Copy binaries
cp "$DIST_DIR/payload/AyonixGatewayTray" "$APP_DIR/Contents/MacOS/AyonixGatewayTray"
cp "$DIST_DIR/payload/AyonixGatewayService" "$APP_DIR/Contents/Helpers/AyonixGatewayService"

# Bundle ffmpeg (download if not present)
if [ ! -f "$GATEWAY_DIR/dist/ffmpeg/ffmpeg" ]; then
    echo "→ Downloading FFmpeg for macOS..."
    mkdir -p "$GATEWAY_DIR/dist/ffmpeg"
    # In CI, this would download a static ffmpeg build
    echo "WARNING: FFmpeg not found at dist/ffmpeg/ffmpeg — download manually or via CI"
fi
if [ -f "$GATEWAY_DIR/dist/ffmpeg/ffmpeg" ]; then
    cp "$GATEWAY_DIR/dist/ffmpeg/ffmpeg" "$APP_DIR/Contents/Helpers/"
    cp "$GATEWAY_DIR/dist/ffmpeg/ffprobe" "$APP_DIR/Contents/Helpers/"
fi

# Create Info.plist
cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>
    <string>${APP_NAME}</string>
    <key>CFBundleDisplayName</key>
    <string>${APP_NAME}</string>
    <key>CFBundleIdentifier</key>
    <string>com.ayonix.camera-gateway</string>
    <key>CFBundleVersion</key>
    <string>${VERSION}</string>
    <key>CFBundleShortVersionString</key>
    <string>${VERSION}</string>
    <key>CFBundleExecutable</key>
    <string>AyonixGatewayTray</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>LSMinimumSystemVersion</key>
    <string>12.0</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHighResolutionCapable</key>
    <true/>
</dict>
</plist>
PLIST

# Install LaunchAgent for service persistence
AGENT_PLIST="$APP_DIR/Contents/Resources/com.ayonix.camera-gateway.plist"
cat > "$AGENT_PLIST" <<AGENT
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.ayonix.camera-gateway</string>
    <key>ProgramArguments</key>
    <array>
        <string>/Applications/Ayonix Camera Gateway.app/Contents/Helpers/AyonixGatewayService</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/ayonix-gateway.out.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/ayonix-gateway.err.log</string>
</dict>
</plist>
AGENT

echo "→ .app bundle created at $APP_DIR"

# Codesign (requires Developer ID certificate)
if [ -n "${CODESIGN_IDENTITY:-}" ]; then
    echo "→ Signing with identity: $CODESIGN_IDENTITY"
    codesign --deep --force --options runtime \
        --sign "$CODESIGN_IDENTITY" \
        --entitlements packaging/macos/entitlements.plist \
        "$APP_DIR"
else
    echo "⚠ Skipping codesign (set CODESIGN_IDENTITY env var)"
fi

# Notarize (requires Apple credentials)
if [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
    echo "→ Notarizing..."
    ditto -c -k --keepParent "$APP_DIR" "$DIST_DIR/app.zip"
    xcrun notarytool submit "$DIST_DIR/app.zip" \
        --apple-id "$APPLE_ID" \
        --team-id "$APPLE_TEAM_ID" \
        --password "$APPLE_APP_PASSWORD" \
        --wait
    xcrun stapler staple "$APP_DIR"
    rm "$DIST_DIR/app.zip"
else
    echo "⚠ Skipping notarization (set APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD)"
fi

# Create DMG
echo "→ Creating DMG..."
DMG_NAME="AyonixCameraGateway-${VERSION}.dmg"
if command -v create-dmg &>/dev/null; then
    create-dmg \
        --volname "$APP_NAME" \
        --window-pos 200 120 \
        --window-size 600 400 \
        --icon-size 100 \
        --app-drop-link 450 185 \
        --icon "$APP_NAME.app" 150 185 \
        "$DIST_DIR/$DMG_NAME" \
        "$APP_DIR"
else
    hdiutil create -volname "$APP_NAME" -srcfolder "$APP_DIR" \
        -ov -format UDZO "$DIST_DIR/$DMG_NAME"
fi

# SHA256
SHA=$(shasum -a 256 "$DIST_DIR/$DMG_NAME" | awk '{print $1}')
echo "→ DMG: $DIST_DIR/$DMG_NAME"
echo "→ SHA256: $SHA"
echo "$SHA" > "$DIST_DIR/$DMG_NAME.sha256"

echo "=== macOS build complete ==="
