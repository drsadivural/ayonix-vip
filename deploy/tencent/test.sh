#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Checks deploy/tencent without a server: what CI runs.
#
#   deploy/tencent/test.sh [web-image]
#
# 1. compose.yml publishes only the console's HTTPS ports (and Studio on the
#    server's loopback), pins every image, and builds nothing on the server.
#    Behind another web server (activate --tls proxy), even the console is
#    on the loopback only.
# 2. Given the web image (web.Dockerfile), its Caddy, in front of stand-ins
#    for the Supabase services, does what Supabase's own gateway does: asks
#    for the API key where the hosted platform does, turns a key into the
#    key's role, strips each service's prefix, and serves the console with
#    this server's settings.
#
# The whole stack, engine included, is exercised by a real deploy: deploy.sh
# signs in as the administrator and asks the engine for a face template
# before it reports success.
# ──────────────────────────────────────────────────────────────
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WEB_IMAGE="${1:-}"

# ── 1. compose.yml ─────────────────────────────────────────
# render MODE [KEY=VALUE...]: the compose file as server.sh's .env makes it.
render() {
  local mode="$1"; shift
  env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
    AYONIX_TAG=t AYONIX_SITE=frs.example.com PUBLIC_URL=https://frs.example.com \
    POSTGRES_PASSWORD=p JWT_SECRET=j ANON_KEY=a SERVICE_ROLE_KEY=s SECRET_KEY_BASE=k \
    REALTIME_DB_ENC_KEY=r PG_META_CRYPTO_KEY=m AYONIX_API_KEY=x "$@" \
    docker compose -p ayonix-frs --project-directory "$HERE" -f "$HERE/compose.yml" config --format json \
  | python3 -c '
import json, sys
mode = sys.argv[1]
c = json.load(sys.stdin)["services"]
def ports(name):
    return sorted("%s:%s/%s" % (p.get("host_ip") or "*", p["published"], p.get("protocol", "tcp")) for p in c[name].get("ports", []))

for name, svc in c.items():
    assert "build" not in svc, f"{name} would build on the server"
    assert svc.get("network_mode") != "host", f"{name} is on the host network, which publishes everything it listens on"
    image = svc["image"]
    assert ":" in image.rsplit("/", 1)[-1] and not image.endswith(":latest"), f"{name}: {image} is not pinned to a version"
    if name not in ("web", "studio"):
        assert ports(name) == [], f"{name} publishes {ports(name)}"

if mode == "proxy":
    assert ports("web") == ["127.0.0.1:8780/tcp", "127.0.0.1:8781/tcp", "127.0.0.1:8781/udp"], ports("web")
    assert c["web"]["environment"]["AYONIX_LISTEN"] == ":80", c["web"]["environment"]["AYONIX_LISTEN"]
else:
    assert ports("web") == ["*:443/tcp", "*:443/udp", "*:80/tcp"], ports("web")
    assert c["web"]["environment"]["AYONIX_LISTEN"] == "frs.example.com", c["web"]["environment"]["AYONIX_LISTEN"]
assert ports("studio") == ["127.0.0.1:3000/tcp"], "Studio must stay on the loopback: %s" % ports("studio")
assert c["functions"]["environment"]["VERIFY_JWT"] == "true", "the functions would skip the JWT check"
assert c["functions"]["environment"]["INFERENCE_SERVER_URL"] == "http://ayonix-server:8100"
assert c["auth"]["environment"]["API_EXTERNAL_URL"] == "https://frs.example.com/auth/v1"
assert c["realtime"]["container_name"] != "realtime-dev.supabase-realtime", "upstream Supabase stacks use that name: two on one machine would collide"
data = {v["source"] for v in c["db"]["volumes"] if v["type"] == "volume"}
assert "db-data" in data, "the database is not on a named volume"
print("compose.yml (" + mode + "): the console on " + ", ".join(ports("web")) + ", Studio on the loopback, nothing else published, every image pinned")
' "$mode"
}
render direct
render proxy AYONIX_LISTEN=:80 AYONIX_BIND=127.0.0.1 AYONIX_HTTP_PORT=8780 AYONIX_HTTPS_PORT=8781 AYONIX_TRUSTED_PROXIES=private_ranges

[ -n "$WEB_IMAGE" ] || exit 0

# ── 2. The gateway ─────────────────────────────────────────
NET="frs-test-$$"
STUB="$NET-stub"
WEB="$NET-web"
BEHIND="$NET-behind"
cleanup() { docker rm -f "$STUB" "$WEB" "$BEHIND" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$NET" >/dev/null

# One Caddy answering as every service: it echoes the port it was reached on,
# the path, the Authorization header and the Host, so the test sees exactly
# what each would get.
STUB_CONFIG=':3000, :4000, :5000, :9000, :9999 {
	header Content-Type text/plain
	respond "port={http.request.local.port} path={http.request.uri} auth={http.request.header.Authorization} host={http.request.host} prefix={http.request.header.X-Forwarded-Prefix} proto={http.request.header.X-Forwarded-Proto}"
}'
docker run -d --name "$STUB" --network "$NET" -e STUB_CONFIG="$STUB_CONFIG" \
  --network-alias auth --network-alias rest --network-alias storage --network-alias functions --network-alias realtime \
  --entrypoint sh "$WEB_IMAGE" -c 'printf "%s\n" "$STUB_CONFIG" > /tmp/Caddyfile && exec caddy run --config /tmp/Caddyfile --adapter caddyfile' >/dev/null

ANON="anon-$(openssl rand -hex 8)"
SERVICE="service-$(openssl rand -hex 8)"
docker run -d --name "$WEB" --network "$NET" -p 127.0.0.1:28443:443 \
  -e AYONIX_SITE=frs.test -e AYONIX_LISTEN=frs.test -e AYONIX_TLS=internal \
  -e ANON_KEY="$ANON" -e SERVICE_ROLE_KEY="$SERVICE" "$WEB_IMAGE" >/dev/null
# The same console behind another web server: plain HTTP on a loopback port.
docker run -d --name "$BEHIND" --network "$NET" -p 127.0.0.1:28780:80 \
  -e AYONIX_SITE=frs.test -e AYONIX_LISTEN=:80 -e AYONIX_TLS=proxy -e AYONIX_TRUSTED_PROXIES=private_ranges \
  -e ANON_KEY="$ANON" -e SERVICE_ROLE_KEY="$SERVICE" "$WEB_IMAGE" >/dev/null

B=https://frs.test:28443
CURL=(curl -sk --noproxy "*" --max-time 5 --resolve frs.test:28443:127.0.0.1)
for _ in $(seq 1 30); do [ "$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$B/" || true)" = 200 ] && break; sleep 1; done

fail() { echo "FAIL: $*"; docker logs --tail 20 "$WEB" 2>&1; exit 1; }
# expect WHAT STATUS BODY-SUBSTRING curl-args...
expect() {
  local what="$1" want="$2" body="$3" out code
  shift 3
  out="$("${CURL[@]}" -w '\n%{http_code}' "$@" || true)"
  code="${out##*$'\n'}"; out="${out%$'\n'*}"
  [ "$code" = "$want" ] || fail "$what: HTTP $code, expected $want ($(printf '%s' "$out" | head -c 200))"
  case "$out" in *"$body"*) ;; *) fail "$what: the answer lacks '$body': $(printf '%s' "$out" | head -c 300)";; esac
  echo "ok: $what"
}

expect "the console" 200 '<div id="root">' "$B/"
expect "a deep link gets the console" 200 '<div id="root">' "$B/settings/gateways"
expect "a missing script is a 404, not the page" 404 '' "$B/assets/gone-123.js"
expect "/env.js points the console here, with the public key" 200 "\"supabaseUrl\": \"same-origin\", \"supabaseAnonKey\": \"$ANON\"" "$B/env.js"

expect "database API: no key, refused" 401 'Invalid API key' "$B/rest/v1/persons"
expect "database API: a wrong key, refused" 401 'Invalid API key' -H 'apikey: nope' "$B/rest/v1/persons"
expect "database API: the public key acts as its role" 200 "port=3000 path=/persons?select=id auth=Bearer $ANON" -H "apikey: $ANON" "$B/rest/v1/persons?select=id"
expect "database API: a signed-in user's token is kept" 200 "auth=Bearer user-token" -H "apikey: $ANON" -H 'Authorization: Bearer user-token' "$B/rest/v1/persons"
expect "database API: the service key works too" 200 "auth=Bearer $SERVICE" -H "apikey: $SERVICE" "$B/rest/v1/persons"
expect "sign-in: needs the key" 401 'Invalid API key' "$B/auth/v1/settings"
expect "sign-in: with it, prefix stripped" 200 "port=9999 path=/token?grant_type=password" -H "apikey: $ANON" -X POST "$B/auth/v1/token?grant_type=password"
expect "sign-in: knows its public path" 200 "prefix=/auth/v1" -H "apikey: $ANON" "$B/auth/v1/user"
expect "sign-in: email links need no key" 200 "port=9999 path=/verify?token=t" "$B/auth/v1/verify?token=t"
expect "storage: checks tokens itself" 200 "port=5000 path=/object/enrollment-images/a.jpg" "$B/storage/v1/object/enrollment-images/a.jpg"
expect "functions: check tokens themselves" 200 "port=9000 path=/verification-api/provider-status" "$B/functions/v1/verification-api/provider-status"
expect "realtime: needs the key" 401 'Invalid API key' "$B/realtime/v1/api/ping"
expect "realtime API: by its tenant's host name" 200 "port=4000 path=/api/ping auth=Bearer $ANON host=realtime-dev.supabase-realtime" -H "apikey: $ANON" "$B/realtime/v1/api/ping"
expect "realtime socket: key in the query" 200 "port=4000 path=/socket/websocket?apikey=$ANON" "$B/realtime/v1/websocket?apikey=$ANON"

# The functions and Studio use the same routes, unencrypted, on :8000.
code="$(docker exec "$WEB" wget -q -O - --header "apikey: $ANON" http://127.0.0.1:8000/rest/v1/x 2>/dev/null || true)"
case "$code" in *port=3000*) echo "ok: the internal listener on :8000";; *) fail "the internal listener on :8000 answered: $code";; esac

# Behind another web server, which sends the browser's scheme along.
P=http://frs.test:28780
for _ in $(seq 1 30); do [ "$("${CURL[@]}" -o /dev/null -w '%{http_code}' --resolve frs.test:28780:127.0.0.1 "$P/" || true)" = 200 ] && break; sleep 1; done
expect "behind a proxy: the console, over plain HTTP" 200 '<div id="root">' --resolve frs.test:28780:127.0.0.1 "$P/"
expect "behind a proxy: the key check still holds" 401 'Invalid API key' --resolve frs.test:28780:127.0.0.1 "$P/rest/v1/persons"
expect "behind a proxy: its https reaches the services" 200 "port=5000 path=/bucket auth= host=frs.test prefix=/storage/v1 proto=https" \
  --resolve frs.test:28780:127.0.0.1 -H 'X-Forwarded-Proto: https' "$P/storage/v1/bucket"
