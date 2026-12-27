#!/usr/bin/env bash
# The console against the development stack: one address for the stack's
# services (the gateway) and the console's own dev server, pointed at it.
#
#   scripts/dev-stack/console.sh [console-port] [gateway-port]
#
# Sign in with a company from scripts/dev-stack/seed.ts.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
PORT="${1:-5180}"
GATEWAY="${2:-54321}"
[ -f "$REPO/.dev-stack/stack.env" ] || { echo "start the stack first: npm run stack:up" >&2; exit 1; }
# shellcheck disable=SC1091
. "$REPO/.dev-stack/stack.env"
if ! (exec 3<>"/dev/tcp/127.0.0.1/$GATEWAY") 2>/dev/null; then
  node "$HERE/gateway.mjs" "$GATEWAY" &
  trap 'kill %1 2>/dev/null || true' EXIT
fi
cd "$REPO"
VITE_SUPABASE_URL="http://127.0.0.1:$GATEWAY" VITE_SUPABASE_PUBLISHABLE_KEY="$DEV_STACK_ANON_KEY" \
  npx vite --port "$PORT" --strictPort --host 127.0.0.1
