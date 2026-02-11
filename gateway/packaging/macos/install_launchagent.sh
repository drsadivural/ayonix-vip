#!/bin/bash
# Post-install: register LaunchAgent so the gateway service starts at login
set -euo pipefail

AGENT_SRC="/Applications/Ayonix Camera Gateway.app/Contents/Resources/com.ayonix.camera-gateway.plist"
AGENT_DST="$HOME/Library/LaunchAgents/com.ayonix.camera-gateway.plist"

if [ -f "$AGENT_SRC" ]; then
    mkdir -p "$HOME/Library/LaunchAgents"
    cp "$AGENT_SRC" "$AGENT_DST"
    launchctl load "$AGENT_DST"
    echo "LaunchAgent installed and loaded."
else
    echo "Error: LaunchAgent plist not found at $AGENT_SRC"
    exit 1
fi
