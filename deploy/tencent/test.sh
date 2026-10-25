#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Checks deploy/tencent without a server: what CI runs.
#
#   deploy/tencent/test.sh [console-image]
#
# 1. The compose file deploy.sh renders, in both shapes (IP, domain), still
#    keeps the inference server off the internet and the console behind its
#    sign-in. It is built from docker-compose.offline.yml, so a change there
#    can undo either; this is where that shows up.
# 2. Given a console image (docker/Dockerfile.ui), its nginx asks for the
#    sign-in when told to, and still serves the LAN stack without one by
#    default.
# ──────────────────────────────────────────────────────────────
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
UI_IMAGE="${1:-}"

render() {
  local files=(-f "$REPO/docker/docker-compose.offline.yml" -f "$HERE/compose.tencent.yml")
  [ "$1" = domain ] && files+=(-f "$HERE/compose.domain.yml")
  (cd "$REPO/docker" && AYONIX_API_KEY=x AYONIX_TAG=t AYONIX_DOMAIN=frs.example.com AYONIX_CADDY_IMAGE=caddy \
    docker compose -p ayonix-frs "${files[@]}" config --format json)
  # deploy.sh renders with interpolation off, for the server's .env; that has
  # to work too.
  (cd "$REPO/docker" && docker compose -p ayonix-frs "${files[@]}" config --no-interpolate --no-path-resolution >/dev/null)
}

for shape in ip domain; do
  render "$shape" | python3 -c '
import json, sys
shape = sys.argv[1]
c = json.load(sys.stdin)["services"]
def ports(svc):
    return sorted(str(p["published"]) + "/" + p.get("protocol", "tcp") for p in c[svc].get("ports", []))

for name, svc in c.items():
    assert "build" not in svc, f"{name} would build on the server"
    assert svc.get("network_mode") != "host", f"{name} is on the host network, which publishes everything it listens on"
    assert "8100" not in [str(p["published"]) for p in svc.get("ports", [])], f"{name} publishes 8100"
    assert svc.get("pull_policy") == "never", f"{name} would pull from a registry"

srv, ui = c["ayonix-server"], c["ayonix-ui"]
assert srv["image"] == "ayonix-frs/server:t", srv["image"]
assert ports("ayonix-server") == [], ports("ayonix-server")
assert ui["environment"]["AYONIX_AUTH_REALM"] not in ("", "off"), "the console would have no sign-in"
assert ui["environment"]["AYONIX_UPSTREAM"] == "ayonix-server:8100"
assert "/etc/nginx/auth/htpasswd" in [v["target"] for v in ui["volumes"]]
if shape == "ip":
    assert ports("ayonix-ui") == ["443/tcp", "80/tcp"], ports("ayonix-ui")
    assert "caddy" not in c
else:
    assert ports("ayonix-ui") == [], ports("ayonix-ui")
    assert ports("caddy") == ["443/tcp", "443/udp", "80/tcp"], ports("caddy")
front = "caddy" if shape == "domain" else "ayonix-ui"
print(f"compose ({shape}): server unpublished, console behind its sign-in on {front} {ports(front)}")
' "$shape"
done

[ -n "$UI_IMAGE" ] || exit 0

# ── The console image's nginx ──────────────────────────────
WORK="$(mktemp -d)"
NET="frs-test-$$"
cleanup() { docker rm -f "$NET-api" "$NET-lan" "$NET-pub" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
docker network create "$NET" >/dev/null

# A stand-in for the inference server: answers /api/health.
mkdir -p "$WORK/api/api"
echo '{"status":"ok"}' > "$WORK/api/api/health"
docker run -d --name "$NET-api" --network "$NET" --network-alias ayonix-server \
  -v "$WORK/api:/usr/share/nginx/html:ro" "$UI_IMAGE" sh -c 'rm -f /docker-entrypoint.d/*; printf "server { listen 8100; root /usr/share/nginx/html; default_type application/json; }\n" > /etc/nginx/conf.d/default.conf; exec nginx -g "daemon off;"' >/dev/null

PASSWORD="test-$(openssl rand -hex 6)"
printf 'admin:%s\n' "$(printf '%s' "$PASSWORD" | openssl passwd -6 -stdin)" > "$WORK/htpasswd"
chmod 644 "$WORK/htpasswd"

docker run -d --name "$NET-lan" --network "$NET" -p 127.0.0.1:18443:443 -p 127.0.0.1:18080:80 \
  -e AYONIX_API_KEY=k -e AYONIX_UPSTREAM=ayonix-server:8100 "$UI_IMAGE" >/dev/null
docker run -d --name "$NET-pub" --network "$NET" -p 127.0.0.1:28443:443 -p 127.0.0.1:28080:80 -p 127.0.0.1:28081:8080 \
  -e AYONIX_API_KEY=k -e AYONIX_UPSTREAM=ayonix-server:8100 -e AYONIX_HTTPS_PORT=443 -e "AYONIX_AUTH_REALM=Ayonix FRS" \
  -v "$WORK/htpasswd:/etc/nginx/auth/htpasswd:ro" "$UI_IMAGE" >/dev/null

code() { curl -sk -o /dev/null -w '%{http_code}' --max-time 5 "$@" || true; }
expect() {
  local want="$1" what="$2"; shift 2
  local got; got="$(code "$@")"
  [ "$got" = "$want" ] || { echo "FAIL: $what: HTTP $got, expected $want"; docker logs "$NET-pub" 2>&1 | tail -20; exit 1; }
  echo "ok: $what ($got)"
}
expect_redirect() {
  local want="$1" what="$2" url="$3" got
  got="$(curl -s -o /dev/null -w '%{redirect_url}' --max-time 5 "$url" || true)"
  [ "$got" = "$want" ] || { echo "FAIL: $what: redirects to '$got', expected '$want'"; exit 1; }
  echo "ok: $what ($got)"
}

for _ in $(seq 1 30); do [ "$(code https://127.0.0.1:28443/)" = 401 ] && [ "$(code https://127.0.0.1:18443/)" = 200 ] && break; sleep 1; done

expect 200 "LAN default: the console, no sign-in" https://127.0.0.1:18443/
expect 200 "LAN default: the API proxy" https://127.0.0.1:18443/api/health
expect_redirect https://127.0.0.1:8443/x "LAN default: HTTP redirects to 8443" http://127.0.0.1:18080/x

expect 401 "public: the console asks for the sign-in" https://127.0.0.1:28443/
expect 401 "public: so does the API" https://127.0.0.1:28443/api/health
expect 401 "public: so does the WebSocket path" https://127.0.0.1:28443/ws/recognition/x
expect 401 "public: a wrong password is refused" -u admin:wrong https://127.0.0.1:28443/
expect 200 "public: signed in, the console" -u "admin:$PASSWORD" https://127.0.0.1:28443/
expect 200 "public: signed in, the API" -u "admin:$PASSWORD" https://127.0.0.1:28443/api/health
expect 401 "public: the plain-HTTP port for Caddy asks too" http://127.0.0.1:28081/
expect 200 "public: and signs in the same way" -u "admin:$PASSWORD" http://127.0.0.1:28081/api/health
expect_redirect https://127.0.0.1:443/x "public: HTTP redirects to 443" http://127.0.0.1:28080/x
