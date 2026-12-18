#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS — add this computer as an AI box or NVR (Linux, macOS).
#
# The console's Gateways → Add NVR / AI box gives the command, e.g.
#
#   curl -fsSL https://frs.example.com/edge/install.sh -o ayonix-edge.sh && \
#     sudo AYX_KEY='ayx_…' AYX_URL=https://frs.example.com bash ayonix-edge.sh
#
# For a server with its own (self-signed) certificate the command first
# fetches that certificate, checks its fingerprint, and passes it on as
# AYX_CA: everything this script downloads is checked against it.
#
# Settings, in the environment:
#   AYX_KEY     connection key from the console (required; one device, 24 hours)
#   AYX_URL     the server's address (required)
#   AYX_CA      the server's certificate authority (PEM file), for a self-signed server
#   AYX_NAME    how the console lists this device (default: as the connection code says)
#   AYX_KIND    aibox or nvr (default: as the connection code says)
#   AYX_ENGINE  this device's own Ayonix FRS engine, e.g. http://127.0.0.1:8100,
#               for the feature extraction and recognition roles
#   AYX_ENGINE_TOKEN_FILE  that engine's API key, in a file
#   AYX_UPDATE  1: update a device that is paired already, with no key (the
#               console's update button: gateway/installer/update.sh runs this)
#
# Installs the Ayonix gateway agent with face processing (OpenCV) as a
# service, pairs it with the server, and starts it. Running it again updates
# the software and keeps the pairing.
# ──────────────────────────────────────────────────────────────
set -euo pipefail

say() { printf '→ %s\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root: sudo AYX_KEY='…' AYX_URL=… bash $0"
KEY="${AYX_KEY:-}"
URL="${AYX_URL:-}"
URL="${URL%/}"
CA="${AYX_CA:-}"
UPDATE="${AYX_UPDATE:-}"
[ -n "$KEY" ] || [ "$UPDATE" = 1 ] || die "AYX_KEY is not set: copy the whole command from the console's Gateways → Add NVR / AI box."
[ -n "$URL" ] || die "AYX_URL is not set: copy the whole command from the console's Gateways → Add NVR / AI box."
[ -z "$KEY" ] || case "$KEY" in ayx_*) ;; *) die "AYX_KEY does not look like a connection key (ayx_…)." ;; esac
case "$URL" in
  https://*) ;;
  http://127.0.0.1*|http://localhost*) ;;
  *) die "AYX_URL must start with https:// (got $URL)" ;;
esac
if [ -n "$CA" ]; then
  [ -r "$CA" ] || die "Cannot read the server certificate $CA"
  CA="$(cd "$(dirname "$CA")" && pwd)/$(basename "$CA")"
fi
command -v curl >/dev/null || die "curl is needed"
command -v tar >/dev/null || die "tar is needed"

CURL=(curl -fsSL --retry 3 --connect-timeout 15)
[ -n "$CA" ] && CURL+=(--cacert "$CA")

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# fetch <path under /edge/> <file>: the file and its .sha256 beside it on the server.
fetch() {
  "${CURL[@]}" -o "$WORK/$2" "$URL/edge/$1" || die "Could not download $URL/edge/$1"
  "${CURL[@]}" -o "$WORK/$2.sha256" "$URL/edge/$1.sha256" || die "Could not download $URL/edge/$1.sha256"
  [ "$(sha256 "$WORK/$2")" = "$(tr -d ' \n\r' < "$WORK/$2.sha256" | cut -c1-64)" ] \
    || die "$1 did not download intact; run the command again"
}

say "Downloading the Ayonix edge agent from $URL"
fetch ayonix-edge.tar.gz agent.tar.gz
fetch models/yunet.onnx yunet.onnx
tar -xzf "$WORK/agent.tar.gz" -C "$WORK"
[ -f "$WORK/ayonix-edge/installer/install.sh" ] || die "The agent package is incomplete"
API="$URL/functions/v1/gateway-api"

# ── Linux (systemd) ──────────────────────────────────────────
install_linux() {
  local args=(--api "$API" --server "$URL" --edge --model "$WORK/yunet.onnx")
  [ -n "$CA" ] && args+=(--ca-file "$CA")
  [ -n "${AYX_NAME:-}" ] && args+=(--name "$AYX_NAME")
  [ -n "${AYX_KIND:-}" ] && args+=(--kind "$AYX_KIND")
  [ -n "${AYX_ENGINE:-}" ] && args+=(--engine "$AYX_ENGINE")
  [ -n "${AYX_ENGINE_TOKEN_FILE:-}" ] && args+=(--engine-token-file "$AYX_ENGINE_TOKEN_FILE")
  AYX_KEY="$KEY" bash "$WORK/ayonix-edge/installer/install.sh" "${args[@]}"
}

# ── macOS (launchd) ──────────────────────────────────────────
# The service runs as a hidden role account, _ayonixgw, from a private
# virtualenv; its state (pairing, cameras) is owner-only.
install_macos() {
  local APP_DIR=/usr/local/ayonix-gateway
  local STATE_DIR=/Library/AyonixGateway
  local SVC=_ayonixgw
  local LABEL=com.ayonix.gateway
  local PLIST="/Library/LaunchDaemons/$LABEL.plist"
  local CLI=/usr/local/bin/ayonix-gateway
  local PORT="${AYONIX_GATEWAY_PORT:-17610}"
  local PY
  PY="$(command -v python3 || true)"
  if [ -z "$PY" ] || ! "$PY" -c 'import sys, venv; assert sys.version_info >= (3, 9)' 2>/dev/null; then
    die "Python 3.9 or later is needed: install it from python.org, or run: xcode-select --install"
  fi
  command -v ffmpeg >/dev/null || say "ffmpeg not found: face processing works without it; live view through this device needs it (brew install ffmpeg)"

  if ! dscl . -read "/Users/$SVC" >/dev/null 2>&1; then
    say "Creating service account $SVC"
    local id=400
    while dscl . -list /Users UniqueID | awk '{print $2}' | grep -qx "$id" \
       || dscl . -list /Groups PrimaryGroupID | awk '{print $2}' | grep -qx "$id"; do
      id=$((id + 1))
      [ "$id" -lt 500 ] || die "No free system account id between 400 and 499"
    done
    dscl . -create "/Groups/$SVC" PrimaryGroupID "$id"
    dscl . -create "/Groups/$SVC" RealName "Ayonix Gateway"
    dscl . -create "/Groups/$SVC" Password '*'
    dscl . -create "/Users/$SVC" UniqueID "$id"
    dscl . -create "/Users/$SVC" PrimaryGroupID "$id"
    dscl . -create "/Users/$SVC" UserShell /usr/bin/false
    dscl . -create "/Users/$SVC" NFSHomeDirectory "$STATE_DIR"
    dscl . -create "/Users/$SVC" RealName "Ayonix Gateway"
    dscl . -create "/Users/$SVC" Password '*'
    dscl . -create "/Users/$SVC" IsHidden 1
  fi
  install -d -m 0700 -o "$SVC" -g "$SVC" "$STATE_DIR"

  launchctl bootout "system/$LABEL" >/dev/null 2>&1 || true
  say "Installing into $APP_DIR"
  rm -rf "$APP_DIR/src"
  install -d -m 0755 "$APP_DIR" "$APP_DIR/src" "$APP_DIR/models"
  cp -R "$WORK/ayonix-edge/service" "$WORK/ayonix-edge/service_entry.py" "$WORK/ayonix-edge/build_info.py" \
        "$WORK/ayonix-edge/requirements.txt" "$WORK/ayonix-edge/requirements-edge.txt" \
        "$WORK/ayonix-edge/requirements-engine.txt" "$APP_DIR/src/"
  install -m 0644 "$WORK/yunet.onnx" "$APP_DIR/models/yunet.onnx"
  [ -x "$APP_DIR/venv/bin/python" ] || "$PY" -m venv "$APP_DIR/venv"
  say "Installing Python packages (a few minutes the first time)"
  "$APP_DIR/venv/bin/python" -m pip install --quiet --upgrade pip
  # netifaces is compiled on install and optional: leave it out if this Mac
  # cannot build it. The tray app's packages (pystray, Pillow) are not the
  # service's.
  grep -vE '^(netifaces|pystray|Pillow)([^A-Za-z0-9_.-]|$)' "$APP_DIR/src/requirements.txt" > "$WORK/requirements.txt"
  "$APP_DIR/venv/bin/python" -m pip install --quiet -r "$WORK/requirements.txt" -r "$APP_DIR/src/requirements-edge.txt"
  "$APP_DIR/venv/bin/python" -m pip install --quiet -r "$APP_DIR/src/requirements-engine.txt" >/dev/null 2>&1 \
    || say "No onnxruntime for this Mac: its face engine runs on OpenCV"
  "$APP_DIR/venv/bin/python" -m pip install --quiet "$(grep '^netifaces' "$APP_DIR/src/requirements.txt")" >/dev/null 2>&1 \
    || say "netifaces could not be built: the camera scan uses this Mac's main network only"
  chown -R root:wheel "$APP_DIR"

  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$APP_DIR/venv/bin/python</string><string>$APP_DIR/src/service_entry.py</string></array>
  <key>UserName</key><string>$SVC</string>
  <key>GroupName</key><string>$SVC</string>
  <key>WorkingDirectory</key><string>$STATE_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AYONIX_GATEWAY_HOME</key><string>$STATE_DIR</string>
    <key>HOME</key><string>$STATE_DIR</string>
    <key>AYONIX_GATEWAY_PORT</key><string>$PORT</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$STATE_DIR/service.log</string>
  <key>StandardErrorPath</key><string>$STATE_DIR/service.log</string>
</dict>
</plist>
EOF
  chown root:wheel "$PLIST"
  chmod 0644 "$PLIST"

  cat > "$CLI" <<EOF
#!/bin/sh
# Ayonix gateway command line: pair | status | unpair | engine (see --help).
if [ "\$(id -u)" -eq 0 ]; then
  exec sudo -u $SVC --preserve-env=AYX_KEY,AYONIX_ENGINE_TOKEN env AYONIX_GATEWAY_HOME=$STATE_DIR HOME=$STATE_DIR AYONIX_GATEWAY_PORT=$PORT $APP_DIR/venv/bin/python $APP_DIR/src/service_entry.py "\$@"
fi
echo "ayonix-gateway: run with sudo (the gateway's state belongs to the $SVC account)" >&2
exit 77
EOF
  chmod 0755 "$CLI"

  launchctl bootstrap system "$PLIST"
  launchctl enable "system/$LABEL" || true
  say "Waiting for the service to start"
  local ok=""
  for _ in $(seq 1 60); do
    if curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=1; break; fi
    sleep 1
  done
  [ -n "$ok" ] || { tail -n 40 "$STATE_DIR/service.log" >&2 || true; die "The service did not come up on port $PORT"; }

  local pair_status=0
  if "$CLI" status --json 2>/dev/null | grep -q '"paired": true'; then
    say "Already paired — keeping it (to move this device: sudo ayonix-gateway unpair, then run this again)"
  elif [ -z "$KEY" ]; then
    die "This Mac is not paired: run the install command from the console's Gateways → Add NVR / AI box."
  else
    local args=(pair --api "$API")
    if [ -n "$CA" ]; then
      install -m 0600 -o "$SVC" -g "$SVC" "$CA" "$STATE_DIR/server-ca.pem"
      args+=(--ca-file "$STATE_DIR/server-ca.pem")
    fi
    [ -n "${AYX_NAME:-}" ] && args+=(--name "$AYX_NAME")
    [ -n "${AYX_KIND:-}" ] && args+=(--kind "$AYX_KIND")
    AYX_KEY="$KEY" "$CLI" "${args[@]}" || pair_status=$?
  fi
  if [ -n "${AYX_ENGINE:-}" ]; then
    local token=""
    [ -n "${AYX_ENGINE_TOKEN_FILE:-}" ] && token="$(cat "$AYX_ENGINE_TOKEN_FILE")"
    AYONIX_ENGINE_TOKEN="$token" "$CLI" engine --url "$AYX_ENGINE" || true
  fi
  echo
  "$CLI" status || true
  cat <<EOF

  Service:  sudo launchctl print system/$LABEL
  Logs:     $STATE_DIR/service.log
  Remove:   sudo launchctl bootout system/$LABEL && sudo rm -rf $APP_DIR $PLIST $CLI
EOF
  return "$pair_status"
}

case "$(uname -s)" in
  Linux) install_linux ;;
  Darwin) install_macos ;;
  *) die "This script installs on Linux and macOS. For Windows, use the Windows tab in the console." ;;
esac
