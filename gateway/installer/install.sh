#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix Camera Gateway — Linux installer (Ubuntu / Debian, systemd)
#
#   sudo ./install.sh [--code CODE] [--name "Gateway name"] [--api URL]
#   sudo AYX_KEY=ayx_… ./install.sh --api URL --kind aibox --edge \
#        [--ca-file server-ca.pem] [--model yunet.onnx] [--engine URL]
#
# Installs the gateway as the `ayonix-gateway` systemd service, then — with
# --code — pairs it with frs.ayonix.com using a code from Settings → Gateways,
# or — with a connection key (--key, or AYX_KEY) — with the server of the
# console's Gateways → Add NVR / AI box command, which runs this for you.
# --edge adds face processing on this device (the detection, extraction and
# recognition roles; --model is the face detector, --engine this device's own
# recognition engine). Running it again updates the software and keeps the
# pairing. A device with face processing can also update itself when the
# console asks (--server is where from: the address before
# /functions/v1/gateway-api, by default): see update.sh.
#
# Works from either:
#   * the release tarball (ayonix-camera-gateway-<version>-linux-x86_64.tar.gz),
#     which carries a self-contained binary in bin/ — no Python needed; or
#   * a checkout of the repository (gateway/installer/install.sh), which runs
#     the service from source in a private virtualenv.
#
# Layout:
#   /opt/ayonix-gateway            program files
#   /var/lib/ayonix-gateway        pairing token, API key, camera database (0700)
#   /usr/local/bin/ayonix-gateway  pair | status | unpair, run as the service account
#   /opt/ayonix-gateway/update.sh  the update the console asks for, run as root by
#                                  ayonix-gateway-update.path/.service, with
#                                  update.env (its server) beside it
#   /var/lib/ayonix-gateway-update how the last update went (status.json)
# ──────────────────────────────────────────────────────────────
set -euo pipefail

APP_DIR="/opt/ayonix-gateway"
STATE_DIR="/var/lib/ayonix-gateway"
SERVICE_NAME="ayonix-gateway"
SERVICE_USER="ayonix-gateway"
UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
UPDATE_UNIT="/etc/systemd/system/${SERVICE_NAME}-update.service"
UPDATE_PATH_UNIT="/etc/systemd/system/${SERVICE_NAME}-update.path"
UPDATE_STATUS_DIR="/var/lib/${SERVICE_NAME}-update"
CLI_PATH="/usr/local/bin/ayonix-gateway"
PORT="${AYONIX_GATEWAY_PORT:-17610}"
# Where the first installer kept its state; migrated once if found.
LEGACY_STATE_DIR="/home/${SERVICE_USER}/.ayonix-gateway"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CODE=""
NAME=""
API=""
SERVER=""
KEY="${AYX_KEY:-}"
CA_FILE=""
KIND=""
EDGE=0
MODEL=""
ENGINE=""
ENGINE_TOKEN_FILE=""

usage() {
  sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --code) CODE="${2:-}"; shift 2 ;;
    --code=*) CODE="${1#*=}"; shift ;;
    --name) NAME="${2:-}"; shift 2 ;;
    --name=*) NAME="${1#*=}"; shift ;;
    --api) API="${2:-}"; shift 2 ;;
    --api=*) API="${1#*=}"; shift ;;
    --server) SERVER="${2:-}"; shift 2 ;;
    --server=*) SERVER="${1#*=}"; shift ;;
    --key) KEY="${2:-}"; shift 2 ;;
    --key=*) KEY="${1#*=}"; shift ;;
    --ca-file) CA_FILE="${2:-}"; shift 2 ;;
    --ca-file=*) CA_FILE="${1#*=}"; shift ;;
    --kind) KIND="${2:-}"; shift 2 ;;
    --kind=*) KIND="${1#*=}"; shift ;;
    --edge) EDGE=1; shift ;;
    --model) MODEL="${2:-}"; shift 2 ;;
    --model=*) MODEL="${1#*=}"; shift ;;
    --engine) ENGINE="${2:-}"; shift 2 ;;
    --engine=*) ENGINE="${1#*=}"; shift ;;
    --engine-token-file) ENGINE_TOKEN_FILE="${2:-}"; shift 2 ;;
    --engine-token-file=*) ENGINE_TOKEN_FILE="${1#*=}"; shift ;;
    -h|--help) usage 0 ;;
    *) echo "Unknown option: $1" >&2; usage 64 ;;
  esac
done

say() { printf '→ %s\n' "$*"; }
die() { printf '✗ %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root: sudo $0 $*"
[ -n "$CODE" ] && [ -n "$KEY" ] && die "Give a pairing code or a connection key, not both."
[ -z "$CA_FILE" ] || [ -r "$CA_FILE" ] || die "Cannot read the server certificate $CA_FILE"
[ -z "$MODEL" ] || [ -s "$MODEL" ] || die "Cannot read the face detector model $MODEL"
command -v systemctl >/dev/null && [ -d /run/systemd/system ] \
  || die "systemd is required (this machine is not running it)."

# ── What are we installing from? ─────────────────────────────
if [ -x "$HERE/bin/AyonixGatewayService" ]; then
  MODE="binary"
elif [ -f "$HERE/../service_entry.py" ] && [ -d "$HERE/../service" ]; then
  MODE="source"
  SRC_ROOT="$(cd "$HERE/.." && pwd)"
else
  die "Run this from the extracted release tarball or from gateway/installer in the repository."
fi
VERSION="$(cat "$HERE/VERSION" 2>/dev/null || true)"
say "Installing Ayonix Camera Gateway ${VERSION:+$VERSION }($MODE)"

# ── 1. System packages ───────────────────────────────────────
need_pkgs=()
command -v ffmpeg >/dev/null || need_pkgs+=(ffmpeg)
command -v curl >/dev/null || need_pkgs+=(curl)
if [ "$MODE" = "source" ]; then
  command -v python3 >/dev/null || need_pkgs+=(python3)
  python3 -c 'import venv, ensurepip' 2>/dev/null || need_pkgs+=(python3-venv)
  # netifaces has no wheels for current Pythons and is compiled on install.
  python3 -c 'import os, sysconfig; assert os.path.exists(os.path.join(sysconfig.get_paths()["include"], "Python.h"))' \
    2>/dev/null || need_pkgs+=(python3-dev)
  command -v gcc >/dev/null || need_pkgs+=(build-essential)
fi
# Ubuntu's mirrors are briefly out of step now and then (a package the index
# lists answers 404): refresh and try again, the second time over IPv4.
apt_install() {
  local attempt opts=()
  for attempt in 1 2 3; do
    if DEBIAN_FRONTEND=noninteractive apt-get "${opts[@]}" update -qq \
       && DEBIAN_FRONTEND=noninteractive apt-get "${opts[@]}" install -y -qq --fix-missing "$@" >/dev/null; then
      return 0
    fi
    [ "$attempt" -lt 3 ] || break
    say "Ubuntu's package server did not have everything; trying again in 15 s"
    sleep 15
    opts=(-o Acquire::ForceIPv4=true)
  done
  die "Could not install $* from Ubuntu's package servers. Check: sudo apt-get update && sudo apt-get install $*"
}
if [ ${#need_pkgs[@]} -gt 0 ]; then
  if command -v apt-get >/dev/null; then
    say "Installing ${need_pkgs[*]}"
    apt_install "${need_pkgs[@]}"
  else
    die "Please install: ${need_pkgs[*]} (no apt-get on this system)"
  fi
fi

# ── 2. Service account and state ─────────────────────────────
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  say "Creating service account $SERVICE_USER"
  useradd --system --user-group --home-dir "$STATE_DIR" --no-create-home \
    --shell /usr/sbin/nologin "$SERVICE_USER"
fi
install -d -m 0700 -o "$SERVICE_USER" -g "$SERVICE_USER" "$STATE_DIR"
if [ ! -f "$STATE_DIR/config.json" ] && [ -f "$LEGACY_STATE_DIR/config.json" ]; then
  say "Moving existing pairing from $LEGACY_STATE_DIR"
  cp -a "$LEGACY_STATE_DIR/." "$STATE_DIR/"
  chown -R "$SERVICE_USER:$SERVICE_USER" "$STATE_DIR"
fi

# ── 3. Program files ─────────────────────────────────────────
if systemctl is-active --quiet "$SERVICE_NAME"; then
  say "Stopping the running service for the update"
  systemctl stop "$SERVICE_NAME"
fi
install -d -m 0755 "$APP_DIR"

if [ "$MODE" = "binary" ]; then
  install -m 0755 "$HERE/bin/AyonixGatewayService" "$APP_DIR/AyonixGatewayService"
  EXEC="$APP_DIR/AyonixGatewayService"
  EXTRA_ENV=""
else
  say "Installing from source into $APP_DIR/src"
  rm -rf "$APP_DIR/src"
  install -d -m 0755 "$APP_DIR/src"
  cp -r "$SRC_ROOT/service" "$SRC_ROOT/service_entry.py" "$SRC_ROOT/build_info.py" \
        "$SRC_ROOT/requirements.txt" "$APP_DIR/src/"
  [ -f "$SRC_ROOT/_build_info_runtime.py" ] && cp "$SRC_ROOT/_build_info_runtime.py" "$APP_DIR/src/"
  [ -f "$SRC_ROOT/requirements-edge.txt" ] && cp "$SRC_ROOT/requirements-edge.txt" "$APP_DIR/src/"
  [ -f "$SRC_ROOT/requirements-engine.txt" ] && cp "$SRC_ROOT/requirements-engine.txt" "$APP_DIR/src/"
  find "$APP_DIR/src" -name '__pycache__' -prune -exec rm -rf {} +
  if [ ! -x "$APP_DIR/venv/bin/python" ]; then
    python3 -m venv "$APP_DIR/venv"
  fi
  "$APP_DIR/venv/bin/python" -m pip install --quiet --upgrade pip
  # The service's packages: requirements.txt less the tray app's (pystray,
  # Pillow), which a service never imports and which have no ready-made
  # build for the newest Pythons (Ubuntu 26.10's 3.14), only a source build
  # that needs image libraries.
  grep -vE '^(pystray|Pillow)([^A-Za-z0-9_.-]|$)' "$APP_DIR/src/requirements.txt" > "$APP_DIR/requirements.service.txt"
  "$APP_DIR/venv/bin/python" -m pip install --quiet -r "$APP_DIR/requirements.service.txt"
  if [ "$EDGE" = 1 ] || [ -f "$APP_DIR/models/yunet.onnx" ]; then
    # An update of a device that does face processing keeps it.
    [ -f "$APP_DIR/src/requirements-edge.txt" ] || die "This package has no face processing (requirements-edge.txt)."
    say "Installing face processing (OpenCV)"
    "$APP_DIR/venv/bin/python" -m pip install --quiet -r "$APP_DIR/src/requirements-edge.txt"
    # The built-in face engine (feature extraction, face recognition) runs on
    # onnxruntime where there is a build for this device, else on OpenCV.
    if [ -f "$APP_DIR/src/requirements-engine.txt" ]; then
      "$APP_DIR/venv/bin/python" -m pip install --quiet -r "$APP_DIR/src/requirements-engine.txt" 2>/dev/null \
        || say "No onnxruntime for this device: its face engine runs on OpenCV"
    fi
  fi
  # The local web console. Optional: without it the service still runs and
  # pairs from the command line, and shows a short landing page instead.
  if [ -f "$SRC_ROOT/ui/package.json" ] && command -v npm >/dev/null; then
    say "Building the local web console"
    (cd "$SRC_ROOT/ui" && npm install --silent --no-audit --no-fund && npm run build --silent)
    rm -rf "$APP_DIR/ui" && cp -r "$SRC_ROOT/ui/dist" "$APP_DIR/ui"
  elif [ ! -d "$APP_DIR/ui" ]; then
    say "npm not found — skipping the local web console (pairing works from the command line)"
  fi
  EXEC="$APP_DIR/venv/bin/python $APP_DIR/src/service_entry.py"
  EXTRA_ENV="Environment=AYONIX_GATEWAY_UI_DIR=$APP_DIR/ui"
fi
if [ "$EDGE" = 1 ] && [ "$MODE" = "binary" ]; then
  die "Face processing needs the source package (the console's Add NVR / AI box command installs it)."
fi
if [ -n "$MODEL" ]; then
  install -d -m 0755 "$APP_DIR/models"
  install -m 0644 "$MODEL" "$APP_DIR/models/yunet.onnx"
fi
chown -R root:root "$APP_DIR"

# ── 3b. Updates the console asks for ─────────────────────────
# A device with face processing (an AI box, an NVR) updates itself when the
# console asks: the agent leaves a request in its folder, and root runs
# update.sh, which installs again from this server. Where from (the server
# and its certificate) is root's, in update.env, never the agent's to choose.
[ -n "$SERVER" ] || case "$API" in
  */functions/v1/gateway-api) SERVER="${API%/functions/v1/gateway-api}" ;;
esac
SELF_UPDATE=0
if [ "$MODE" = "source" ] && { [ "$EDGE" = 1 ] || [ -f "$APP_DIR/models/yunet.onnx" ]; } \
   && [ -f "$HERE/update.sh" ]; then
  case "$SERVER" in
    *[[:space:]\'\"\\]*) ;;
    https://?*|http://127.0.0.1*|http://localhost*) SELF_UPDATE=1 ;;
  esac
fi
UPDATE_ENV_LINES=""
if [ "$SELF_UPDATE" = 1 ]; then
  update_ca=""
  if [ -n "$CA_FILE" ]; then
    # During an update this is the file already in place.
    [ "$CA_FILE" -ef "$APP_DIR/server-ca.pem" ] || install -m 0644 -o root -g root "$CA_FILE" "$APP_DIR/server-ca.pem"
    update_ca="$APP_DIR/server-ca.pem"
  else
    rm -f "$APP_DIR/server-ca.pem"
  fi
  install -m 0755 -o root -g root "$HERE/update.sh" "$APP_DIR/update.sh"
  {
    echo "# Written by install.sh: where this device's agent updates from (update.sh)."
    printf 'AYX_URL=%q\n' "$SERVER"
    printf 'AYX_CA=%q\n' "$update_ca"
    printf 'AYX_REQUEST=%q\n' "$STATE_DIR/update-request"
    printf 'AYX_STATUS_DIR=%q\n' "$UPDATE_STATUS_DIR"
    printf 'AYX_SERVICE=%q\n' "$SERVICE_NAME"
  } > "$APP_DIR/update.env"
  chmod 0644 "$APP_DIR/update.env"
  install -d -m 0755 -o root -g root "$UPDATE_STATUS_DIR"
  cat > "$UPDATE_UNIT" <<EOF
[Unit]
Description=Ayonix Camera Gateway — update the agent from its server (asked for in the console)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$APP_DIR/update.sh
TimeoutStartSec=45min
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${SERVICE_NAME}-update
EOF
  cat > "$UPDATE_PATH_UNIT" <<EOF
[Unit]
Description=Ayonix Camera Gateway — wait for the agent to ask for an update

[Path]
PathExists=$STATE_DIR/update-request
Unit=${SERVICE_NAME}-update.service

[Install]
WantedBy=multi-user.target
EOF
  UPDATE_ENV_LINES="Environment=AYONIX_UPDATE_REQUEST=$STATE_DIR/update-request
Environment=AYONIX_UPDATE_STATUS=$UPDATE_STATUS_DIR/status.json"
else
  # Not for this device (any more): nothing left that could run.
  systemctl disable --now --quiet "${SERVICE_NAME}-update.path" 2>/dev/null || true
  rm -f "$UPDATE_UNIT" "$UPDATE_PATH_UNIT" "$APP_DIR/update.sh" "$APP_DIR/update.env" "$APP_DIR/server-ca.pem"
fi

# ── 4. systemd unit ──────────────────────────────────────────
# The device's hardware video decoders (V4L2: /dev/video*, a Raspberry Pi's)
# belong to the video group, its GPU (/dev/dri) to render: the service may
# open them, as only those groups may. (A group the system has not got would
# stop the unit from starting: only those there are.)
DEVICE_GROUPS=""
for g in video render; do
  if getent group "$g" >/dev/null 2>&1; then DEVICE_GROUPS="${DEVICE_GROUPS:+$DEVICE_GROUPS }$g"; fi
done
DEVICE_GROUPS_LINE=""
[ -n "$DEVICE_GROUPS" ] && DEVICE_GROUPS_LINE="SupplementaryGroups=$DEVICE_GROUPS"
say "Writing $UNIT_FILE"
cat > "$UNIT_FILE" <<EOF
[Unit]
Description=Ayonix Camera Gateway — connects local IP cameras to frs.ayonix.com
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
$DEVICE_GROUPS_LINE
WorkingDirectory=$STATE_DIR
ExecStart=$EXEC
Restart=always
RestartSec=5
Environment=AYONIX_GATEWAY_HOME=$STATE_DIR
Environment=HOME=$STATE_DIR
Environment=AYONIX_GATEWAY_PORT=$PORT
$EXTRA_ENV
$UPDATE_ENV_LINES

# Hardening: the gateway only needs its state directory and outbound network.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$STATE_DIR
PrivateTmp=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true

StandardOutput=journal
StandardError=journal
SyslogIdentifier=$SERVICE_NAME

[Install]
WantedBy=multi-user.target
EOF

# ── 5. `ayonix-gateway` command ──────────────────────────────
# Runs as the service account against the service's state, so a pairing made
# here is the one the service uses (it picks it up within seconds).
cat > "$CLI_PATH" <<EOF
#!/bin/sh
# Ayonix Camera Gateway command line: pair | status | unpair (see --help).
if [ "\$(id -u)" -eq 0 ]; then
  exec runuser -u $SERVICE_USER -- env AYONIX_GATEWAY_HOME=$STATE_DIR HOME=$STATE_DIR AYONIX_GATEWAY_PORT=$PORT $EXEC "\$@"
elif [ "\$(id -un)" = "$SERVICE_USER" ]; then
  exec env AYONIX_GATEWAY_HOME=$STATE_DIR AYONIX_GATEWAY_PORT=$PORT $EXEC "\$@"
fi
echo "ayonix-gateway: run with sudo (the gateway's state belongs to the $SERVICE_USER account)" >&2
exit 77
EOF
chmod 0755 "$CLI_PATH"

# ── 6. Start ─────────────────────────────────────────────────
systemctl daemon-reload
systemctl enable --quiet "$SERVICE_NAME"
systemctl restart "$SERVICE_NAME"
if [ "$SELF_UPDATE" = 1 ]; then
  systemctl enable --quiet --now "${SERVICE_NAME}-update.path"
fi
say "Waiting for the service to start"
for _ in $(seq 1 60); do
  curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  sleep 1
done
if ! curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
  journalctl -u "$SERVICE_NAME" -n 40 --no-pager >&2 || true
  die "The service did not come up on port $PORT. See: journalctl -u $SERVICE_NAME"
fi

# ── 7. Pair ──────────────────────────────────────────────────
pair_status=0
if [ -n "$CA_FILE" ]; then
  # Where the service account can read it; `pair` records it in config.json.
  install -m 0600 -o "$SERVICE_USER" -g "$SERVICE_USER" "$CA_FILE" "$STATE_DIR/server-ca.pem"
fi
if { [ -n "$CODE" ] || [ -n "$KEY" ]; } && "$CLI_PATH" status --json 2>/dev/null | grep -q '"paired": true'; then
  # An update keeps its pairing; the code is left unused for another gateway.
  say "Already paired — keeping it (to move this gateway: sudo ayonix-gateway unpair, then pair)"
elif [ -n "$CODE" ] || [ -n "$KEY" ]; then
  say "Pairing with ${API:-frs.ayonix.com}"
  if [ -n "$KEY" ]; then pair_args=(pair); else pair_args=(pair --code "$CODE"); fi
  [ -n "$NAME" ] && pair_args+=(--name "$NAME")
  [ -n "$API" ] && pair_args+=(--api "$API")
  [ -n "$KIND" ] && pair_args+=(--kind "$KIND")
  [ -n "$CA_FILE" ] && pair_args+=(--ca-file "$STATE_DIR/server-ca.pem")
  # The key goes in the environment, not on a command line other accounts can read.
  AYX_KEY="$KEY" "$CLI_PATH" "${pair_args[@]}" || pair_status=$?
fi
if [ -n "$ENGINE" ]; then
  token=""
  [ -n "$ENGINE_TOKEN_FILE" ] && token="$(cat "$ENGINE_TOKEN_FILE")"
  AYONIX_ENGINE_TOKEN="$token" "$CLI_PATH" engine --url "$ENGINE" || true
fi

echo
"$CLI_PATH" status || true
echo
if ! "$CLI_PATH" status --json 2>/dev/null | grep -q '"paired": true'; then
  cat <<EOF
Installed. To connect this gateway to your account:
  1. In frs.ayonix.com open Settings → Gateways and click "Generate Pairing Code".
  2. Run:  sudo ayonix-gateway pair --code <CODE> --name "$(hostname)"
EOF
elif [ "$EDGE" = 1 ]; then
  cat <<EOF
Connected. In the console → Gateways, scan this device's network for cameras,
add them, and choose what this device does with each one's faces: detection,
feature extraction or recognition.
EOF
else
  cat <<EOF
Connected. In frs.ayonix.com → Cameras, use Auto Scan to find the cameras this
gateway can reach and add them; live view streams through this gateway.
EOF
fi
cat <<EOF

  Service:  systemctl status $SERVICE_NAME
  Logs:     journalctl -u $SERVICE_NAME -f
  Remove:   sudo $APP_DIR/uninstall.sh   (add --purge to also delete the pairing and camera list)
EOF

install -m 0755 "$HERE/uninstall.sh" "$APP_DIR/uninstall.sh" 2>/dev/null || true
exit "$pair_status"
