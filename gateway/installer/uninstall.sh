#!/usr/bin/env bash
# Ayonix Camera Gateway — remove from Linux.
#
#   sudo ./uninstall.sh [--purge]
#
# Stops and removes the service, the program files and the `ayonix-gateway`
# command. The pairing and camera list in /var/lib/ayonix-gateway are kept so a
# reinstall reconnects on its own; --purge deletes them and the service account.
# Revoke the gateway in frs.ayonix.com → Settings → Gateways as well.
set -euo pipefail

SERVICE_NAME="ayonix-gateway"
SERVICE_USER="ayonix-gateway"
APP_DIR="/opt/ayonix-gateway"
STATE_DIR="/var/lib/ayonix-gateway"

PURGE=0
case "${1:-}" in
  --purge) PURGE=1 ;;
  "") ;;
  -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "Unknown option: $1" >&2; exit 64 ;;
esac

[ "$(id -u)" -eq 0 ] || { echo "Run as root: sudo $0 $*" >&2; exit 1; }

systemctl disable --now "${SERVICE_NAME}-update.path" 2>/dev/null || true
systemctl disable --now "$SERVICE_NAME" 2>/dev/null || true
rm -f "/etc/systemd/system/${SERVICE_NAME}.service" /usr/local/bin/ayonix-gateway \
      "/etc/systemd/system/${SERVICE_NAME}-update.service" "/etc/systemd/system/${SERVICE_NAME}-update.path"
systemctl daemon-reload
rm -rf "$APP_DIR" "/var/lib/${SERVICE_NAME}-update"

if [ "$PURGE" -eq 1 ]; then
  rm -rf "$STATE_DIR"
  id "$SERVICE_USER" >/dev/null 2>&1 && userdel "$SERVICE_USER" 2>/dev/null || true
  echo "Removed the gateway, its pairing and its camera list."
else
  echo "Removed the gateway. Pairing and cameras kept in $STATE_DIR (use --purge to delete)."
fi
