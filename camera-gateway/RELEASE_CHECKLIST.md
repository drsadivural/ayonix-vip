# Ayonix Camera Gateway — Release Checklist

## Prerequisites

Ensure the following CI secrets are configured:
- `APPLE_ID` — Apple Developer account email
- `APPLE_APP_SPECIFIC_PASSWORD` — App-specific password for notarization
- `APPLE_TEAM_ID` — Apple Developer Team ID
- `CSC_LINK` — Base64-encoded .p12 certificate (or `CSC_KEY_PASSWORD`)
- `SAAS_BASE_URL` — SaaS API base URL
- `GATEWAY_RELEASE_PUBLISH_TOKEN` — Token for publishing release manifest

---

## Build & Release Steps

### 1. Tag & Push
```bash
git tag gateway-v1.0.25
git push origin gateway-v1.0.25
```
CI will build automatically via `.github/workflows/release.yml`.

### 2. Manual Build (if needed)
```bash
cd camera-gateway

# Build gateway binaries
npm ci
npx pkg index.js --targets node18-macos-x64   --output dist/gateway-macos-x64   --compress GZip
npx pkg index.js --targets node18-macos-arm64 --output dist/gateway-macos-arm64 --compress GZip
chmod +x dist/gateway-macos-x64 dist/gateway-macos-arm64

# Build Electron DMG
cd ui-mac
npm install
npx electron-builder --mac dmg --universal
```

---

## Post-Build Verification

### 3. Code Signing Verification
```bash
APP_PATH="/path/to/Ayonix Camera Gateway.app"

# Deep verify
codesign -vvv --deep --strict "$APP_PATH"

# Gatekeeper check
spctl -a -vv "$APP_PATH"

# Check entitlements
codesign -d --entitlements :- "$APP_PATH"

# Check for quarantine attributes
xattr -lr "$APP_PATH"
```

### 4. Notarization Verification
```bash
# Check stapled ticket
stapler validate "$APP_PATH"

# Check notarization status (if manual)
xcrun notarytool log <submission-id> --apple-id $APPLE_ID --password $APPLE_APP_SPECIFIC_PASSWORD --team-id $APPLE_TEAM_ID
```

### 5. Binary Arch Verification
```bash
# Verify universal binary or correct arch
file "$APP_PATH/Contents/Resources/gateway-bin/gateway-macos-x64"
file "$APP_PATH/Contents/Resources/gateway-bin/gateway-macos-arm64"

# Verify Electron binary is universal
file "$APP_PATH/Contents/MacOS/Ayonix Camera Gateway"
lipo -info "$APP_PATH/Contents/MacOS/Ayonix Camera Gateway"
```

---

## Test Plan

### 6. Fresh Install Scenario (Both Apple Silicon & Intel)

#### a. Run from DMG (should show warning)
1. Download DMG
2. Double-click to mount
3. Launch app directly from mounted DMG
4. **Expected:** DMG warning dialog appears: "Please drag to Applications"
5. Click "Continue Anyway" — app should work but gateway service is not auto-started

#### b. Install to Applications
1. Drag app to /Applications
2. Launch from Applications
3. **Expected:** No DMG warning, app starts normally
4. Click "Startup Diagnostics" → verify all checks show ✅

#### c. First Launch
1. Welcome dialog should appear asking about auto-start
2. Pair with a valid pairing code
3. Start gateway
4. Verify status goes Online

### 7. Diagnostic Mode
```bash
# Launch with verbose diagnostics
open -a "Ayonix Camera Gateway" --args --diagnose

# Or from terminal
"/Applications/Ayonix Camera Gateway.app/Contents/MacOS/Ayonix Camera Gateway" --diagnose
```

### 8. Log Monitoring
```bash
# Stream app logs
log stream --predicate 'process == "Ayonix Camera Gateway"' --info

# Check diagnostic logs
cat ~/Library/Logs/AyonixCameraGateway/startup.log
cat ~/Library/Logs/AyonixCameraGateway/crash.log

# Check gateway service logs
cat ~/.ayonix-gateway/gateway.log
```

### 9. Crash Recovery Test
1. Force-kill the app: `killall -9 "Ayonix Camera Gateway"`
2. Relaunch
3. Check `~/Library/Logs/AyonixCameraGateway/crash.log` for signal handler output
4. App should start normally after crash

---

## Release Pipeline Summary

```
Tag push → CI Build → pkg binaries → beforePack staging → electron-builder (universal)
→ afterSign (notarize) → DMG output → GitHub Release → SaaS manifest update
```

### Critical Build Config
- `hardenedRuntime: true` — Required for notarization
- `afterSign: ./scripts/notarize.js` — Notarizes after signing
- `entitlements.mac.plist` — Main process entitlements (JIT, network, camera)
- `entitlements.plist` — Inherited entitlements for child processes
- `x64ArchFiles` — Tells electron-builder which files differ per arch in universal build
- `beforePack.js` — Stages both arch binaries so file counts match for universal merge

---

## Common Crash Causes & Fixes

| Cause | Symptom | Fix |
|-------|---------|-----|
| Missing `afterSign` | Notarization not happening → Gatekeeper blocks | Add `afterSign` to electron-builder config |
| Wrong entitlements | Crash on launch, code signing invalid | Ensure JIT + unsigned memory + disable lib validation |
| Running from DMG | Write errors, permission issues | DMG detection + user warning |
| Binary arch mismatch | Crash spawning gateway process | Verify with `file` command; use universal build |
| `electron-store` init failure | Crash before window | Wrapped in try/catch with in-memory fallback |
| Missing gateway binary | Silent failure, no gateway | Pre-check in `startGateway()` with user notification |
| Hard-coded dev paths | Binary not found in packaged app | `process.resourcesPath` for packaged, `__dirname` for dev |
