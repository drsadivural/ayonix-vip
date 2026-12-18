#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix Camera Gateway — update this device's agent from its server.
#
# Runs as root, as ayonix-gateway-update.service. ayonix-gateway-update.path
# starts it when the agent leaves an update request in its folder: the
# console's update button sends the AGENT_UPDATE command, and the agent
# answers it this way (gateway/service/self_update.py).
#
# It runs the install again the way the console's install command does
# (deploy/edge/install.sh, with AYX_UPDATE=1: no connection key; the pairing
# and the cameras stay), from the server this device was installed from.
#
# Everything it needs comes from update.env beside it. The installer wrote
# that file, and only root can change it; nothing comes from the agent's own
# folder. The agent can ask for an update, but cannot choose what is
# installed.
#
# If the install fails, the agent the device ran before is put back and
# started again, so a device far away stays connected to try again.
#
# How it went is in $AYX_STATUS_DIR/status.json, which the agent reads and
# reports to the console. All of its output: journalctl -u ayonix-gateway-update
# ──────────────────────────────────────────────────────────────
set -uo pipefail

AYX_URL=""
AYX_CA=""
AYX_REQUEST=""
AYX_STATUS_DIR=""
AYX_SERVICE="ayonix-gateway"
AYX_APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK=""
trap '[ -z "$WORK" ] || rm -rf "$WORK"' EXIT

# The last line that says something, of a file (not pip's notices).
last_line() {
  grep -v '^[[:space:]]*$' "$1" 2>/dev/null | grep -v '^\[notice\]' | tail -n 1 | cut -c1-240
}

# A JSON string's inside: control characters dropped, quotes and backslashes escaped.
json_text() {
  printf '%s' "$1" | tr -d '\000-\037' | cut -c1-300 | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

# report STATE DETAIL [VERSION]: where the agent reads how the update is going.
report() {
  local tmp at
  at="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  tmp="$(mktemp "$AYX_STATUS_DIR/.status.XXXXXX")" || return 0
  printf '{"state":"%s","detail":"%s","version":"%s","at":"%s"}\n' \
    "$1" "$(json_text "${2:-}")" "$(json_text "${3:-}")" "$at" > "$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$AYX_STATUS_DIR/status.json"
}

# The agent's program files and service unit as they are now, to put back.
snapshot() {
  local unit="/etc/systemd/system/$AYX_SERVICE.service"
  mkdir -p "$WORK/before"
  [ -d "$AYX_APP_DIR/src" ] && cp -a "$AYX_APP_DIR/src" "$WORK/before/src"
  [ -f "$unit" ] && cp -a "$unit" "$WORK/before/unit"
  return 0
}

# Back to the agent the device ran before, running. PUT_BACK says whether
# anything had to be: "restarted", or "untouched" when the install stopped
# before it changed anything.
PUT_BACK=""
put_back() {
  local unit="/etc/systemd/system/$AYX_SERVICE.service" changed=0
  if [ -d "$WORK/before/src" ] && ! diff -rq "$WORK/before/src" "$AYX_APP_DIR/src" >/dev/null 2>&1; then
    rm -rf "$AYX_APP_DIR/src"
    cp -a "$WORK/before/src" "$AYX_APP_DIR/src"
    changed=1
  fi
  if [ -f "$WORK/before/unit" ] && ! cmp -s "$WORK/before/unit" "$unit"; then
    cp -a "$WORK/before/unit" "$unit"
    systemctl daemon-reload || true
    changed=1
  fi
  if [ "$changed" = 1 ] || ! systemctl is-active --quiet "$AYX_SERVICE"; then
    systemctl restart "$AYX_SERVICE" || true
    PUT_BACK="restarted"
  else
    PUT_BACK="untouched"
  fi
}

main() {
  local env="$AYX_APP_DIR/update.env" log rc version reason before
  [ -f "$env" ] || { echo "No $env: run the install command on this device again." >&2; return 1; }
  # shellcheck disable=SC1090
  . "$env"
  if [ -z "$AYX_URL" ] || [ -z "$AYX_STATUS_DIR" ]; then
    echo "$env is incomplete: run the install command on this device again." >&2
    return 1
  fi
  install -d -m 0755 "$AYX_STATUS_DIR"

  # Taken up: the agent sees its request gone and this report instead. A
  # symbolic link is removed, not followed.
  [ -z "$AYX_REQUEST" ] || rm -f -- "$AYX_REQUEST"

  report running "Downloading the agent from $AYX_URL"
  WORK="$(mktemp -d)" || { report failed "Could not make a temporary folder"; return 1; }
  log="$WORK/install.log"

  local curl=(curl -fsSL --retry 3 --connect-timeout 15)
  if [ -n "$AYX_CA" ]; then
    if [ ! -r "$AYX_CA" ]; then
      report failed "The server's certificate is missing ($AYX_CA): run the install command again"
      return 1
    fi
    curl+=(--cacert "$AYX_CA")
  fi
  if ! "${curl[@]}" -o "$WORK/install.sh" "$AYX_URL/edge/install.sh" 2>"$log"; then
    report failed "Could not download the agent from $AYX_URL: $(last_line "$log")"
    return 1
  fi

  report running "Installing the new agent (the device's cameras pause while it restarts)"
  echo "Updating the agent from $AYX_URL"
  before="$(sed -n 's/^APP_VERSION = "\([^"]*\)".*/\1/p' "$AYX_APP_DIR/src/build_info.py" 2>/dev/null | head -n 1)"
  snapshot
  # An update, never a pairing: no key, name, type or engine from anywhere
  # else, whatever this was started with.
  env -u AYX_KEY -u AYX_NAME -u AYX_KIND -u AYX_ENGINE -u AYX_ENGINE_TOKEN_FILE \
    AYX_URL="$AYX_URL" AYX_CA="$AYX_CA" AYX_UPDATE=1 bash "$WORK/install.sh" 2>&1 | tee "$log"
  rc=${PIPESTATUS[0]}
  version="$(sed -n 's/^APP_VERSION = "\([^"]*\)".*/\1/p' "$AYX_APP_DIR/src/build_info.py" 2>/dev/null | head -n 1)"
  if [ "$rc" -eq 0 ]; then
    report "done" "Updated" "$version"
    echo "Updated to ${version:-the newest agent}"
    return 0
  fi
  # What went wrong, as the install says it: its "✗" line, or an "Error:" line
  # from the agent's command; else its last words.
  reason="$(grep -iE '^(✗|error:)' "$log" | tail -n 1 | sed -E 's/^(✗|[Ee][Rr][Rr][Oo][Rr]:) *//' | cut -c1-240)"
  [ -n "$reason" ] || reason="$(last_line "$log")"
  reason="${reason:-The install stopped (exit $rc)}"
  reason="${reason%.}"
  echo "The update failed: $reason" >&2
  put_back
  if [ "$PUT_BACK" = "restarted" ]; then
    echo "Put back the agent this device ran before${before:+ ($before)}"
    report failed "$reason. The device runs its previous agent${before:+ ($before)} again." "$before"
  else
    report failed "$reason. Nothing on the device was changed." "$before"
  fi
  return "$rc"
}

# On one line: bash has read it whole before main runs, so the install can
# replace this file meanwhile.
main "$@"; exit $?
