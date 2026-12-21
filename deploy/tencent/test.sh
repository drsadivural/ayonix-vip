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

# Everything this script makes, and how it is removed again. server.sh runs as
# root, so what it makes under ROOT_TMP is root's to remove.
NET="frs-test-$$"
STUB="$NET-stub"
WEB="$NET-web"
BEHIND="$NET-behind"
PORTED="$NET-ported"
ALSO="$NET-also"
ROOT_TMP="$(mktemp -d)"
as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo -n "$@"; fi; }
cleanup() {
  docker rm -f "$STUB" "$WEB" "$BEHIND" "$PORTED" "$ALSO" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  as_root rm -rf "$ROOT_TMP" >/dev/null 2>&1 || true
}
trap cleanup EXIT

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

listen = c["web"]["environment"]["AYONIX_LISTEN"]
public = "https://frs.example.com"
studio = "3000"
if mode == "proxy":
    assert ports("web") == ["127.0.0.1:8780/tcp", "127.0.0.1:8781/tcp", "127.0.0.1:8781/udp"], ports("web")
    assert listen == ":80", listen
elif mode == "ports":
    # 443 and 80 taken (IIS): the console on 9443, plain HTTP on 9080.
    public, studio = "https://frs.example.com:9443", "3330"
    assert ports("web") == ["*:9080/tcp", "*:9443/tcp", "*:9443/udp"], ports("web")
    assert listen == "frs.example.com:9443", listen
elif mode == "also":
    # --also: the console answers on another address too, on the same port;
    # devices and links keep the site.
    public, studio = "https://frs.example.com:9443", "3330"
    assert ports("web") == ["*:9080/tcp", "*:9443/tcp", "*:9443/udp"], ports("web")
    assert listen == "frs.example.com:9443, 100.112.54.44:9443", listen
else:
    assert ports("web") == ["*:443/tcp", "*:443/udp", "*:80/tcp"], ports("web")
    assert listen == "frs.example.com", listen
if mode != "proxy":
    # Caddy listens for the site on the published HTTPS port itself: that is
    # what makes its redirect from plain HTTP name the port.
    https = [p for p in c["web"]["ports"] if p["target"] != 80]
    assert all(str(p["published"]) == str(p["target"]) for p in https), "HTTPS is published on another port than Caddy listens on: %s" % https
assert ports("studio") == ["127.0.0.1:%s/tcp" % studio], "Studio must stay on the loopback: %s" % ports("studio")
assert c["functions"]["environment"]["VERIFY_JWT"] == "true", "the functions would skip the JWT check"
engine_url, engine_replicas = "http://ayonix-server:8100", 1
if mode == "external":
    # The engine elsewhere (the Windows side of a WSL install): the functions
    # call it there, and its container is not run here.
    engine_url, engine_replicas = "http://192.0.2.10:8100", 0
assert c["functions"]["environment"]["INFERENCE_SERVER_URL"] == engine_url, c["functions"]["environment"]["INFERENCE_SERVER_URL"]
assert int(c["ayonix-server"].get("deploy", {}).get("replicas", 1)) == engine_replicas, c["ayonix-server"].get("deploy")
assert c["auth"]["environment"]["API_EXTERNAL_URL"] == public + "/auth/v1", c["auth"]["environment"]["API_EXTERNAL_URL"]
assert c["realtime"]["container_name"] != "realtime-dev.supabase-realtime", "upstream Supabase stacks use that name: two on one machine would collide"
data = {v["source"] for v in c["db"]["volumes"] if v["type"] == "volume"}
assert "db-data" in data, "the database is not on a named volume"
# Caddy keeps its certificate authority, keys and all, in caddy-data: only
# the web container may see it (the functions read the public certificate
# from it over the compose network).
for name, svc in c.items():
    seen = {v.get("source") for v in svc.get("volumes") or []}
    assert name == "web" or "caddy-data" not in seen, f"{name} mounts caddy-data, which holds the private key of the certificate authority"
# Live view: the relay reaches the database through Caddy on the compose
# network, runs its program read-only, and devices are told where it is.
relay = c["relay"]
assert relay["environment"]["SUPABASE_URL"] == "http://web:8000", relay["environment"]["SUPABASE_URL"]
assert [(v["target"], v.get("read_only")) for v in relay["volumes"]] == [("/app", True)], relay["volumes"]
assert c["functions"]["environment"]["AYONIX_RELAY_URL"] == public + "/relay", c["functions"]["environment"]["AYONIX_RELAY_URL"]
# Adding devices: the installer runs its program read-only, keeps its one
# package in a volume of its own, reads only its two settings, and the
# functions reach it on the compose network.
installer = c["installer"]
assert [(v["target"], v.get("read_only")) for v in installer["volumes"]] == [("/app", True), ("/deno-dir", None)], installer["volumes"]
assert "--allow-env=SUPABASE_SERVICE_ROLE_KEY,INSTALLER_PORT" in installer["command"], installer["command"]
assert installer["image"] == relay["image"], "the installer is meant to run on the image the relay already pulled"
assert c["functions"]["environment"]["INSTALLER_URL"] == "http://installer:8092", c["functions"]["environment"]["INSTALLER_URL"]
print("compose.yml (" + mode + "): the console on " + ", ".join(ports("web")) + ", Studio on the loopback, nothing else published, every image pinned")
' "$mode"
}
render direct
render proxy AYONIX_LISTEN=:80 AYONIX_BIND=127.0.0.1 AYONIX_HTTP_PORT=8780 AYONIX_HTTPS_PORT=8781 AYONIX_TRUSTED_PROXIES=private_ranges
render ports AYONIX_LISTEN=frs.example.com:9443 AYONIX_HTTPS_PORT=9443 AYONIX_HTTP_PORT=9080 AYONIX_STUDIO_PORT=3330 PUBLIC_URL=https://frs.example.com:9443
render external AYONIX_ENGINE_URL=http://192.0.2.10:8100 AYONIX_ENGINE_REPLICAS=0
render also "AYONIX_LISTEN=frs.example.com:9443, 100.112.54.44:9443" AYONIX_HTTPS_PORT=9443 AYONIX_HTTP_PORT=9080 AYONIX_STUDIO_PORT=3330 PUBLIC_URL=https://frs.example.com:9443

# ── 1b. The engine's healthcheck ───────────────────────────
# The command compose.yml gives ayonix-server, run against a stand-in for the
# engine's /health. What /health says depends on the engine: Ayonix is "ready"
# only once it has booted; ArcFace says ok from the first second, models or
# not, so the check also wants the model files. A healthcheck that waited for
# "ready" with ArcFace selected would mark a working server unhealthy forever.
env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
  AYONIX_TAG=t AYONIX_SITE=frs.example.com PUBLIC_URL=https://frs.example.com \
  POSTGRES_PASSWORD=p JWT_SECRET=j ANON_KEY=a SERVICE_ROLE_KEY=s SECRET_KEY_BASE=k \
  REALTIME_DB_ENC_KEY=r PG_META_CRYPTO_KEY=m AYONIX_API_KEY=x \
  docker compose -p ayonix-frs --project-directory "$HERE" -f "$HERE/compose.yml" config --format json \
| python3 -c '
import http.server, json, os, subprocess, sys, tempfile, threading

test = json.load(sys.stdin)["services"]["ayonix-server"]["healthcheck"]["test"]
assert test[:2] == ["CMD", "python3"] and test[2] == "-c", test

state = {}
class Health(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps(state["payload"]).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *a):
        pass
server = http.server.HTTPServer(("127.0.0.1", 0), Health)
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_address[1]
assert "127.0.0.1:8100" in test[3], "the healthcheck no longer asks the engine on :8100"
code = test[3].replace("127.0.0.1:8100", "127.0.0.1:%d" % port)

folder = tempfile.mkdtemp()
def models(*names):
    for f in os.listdir(folder):
        os.remove(os.path.join(folder, f))
    for n in names:
        open(os.path.join(folder, n), "wb").close()
def healthy(payload):
    state["payload"] = payload
    r = subprocess.run([sys.executable, "-c", code], env={**os.environ, "MODELS_DIR": folder}, capture_output=True, timeout=30)
    return r.returncode == 0

both = ("det_10g.onnx", "w600k_r50.onnx")
ayonix = lambda s: {"status": "ok" if s != "failed" else "error", "recognition": {"engine": "ayonix", "state": s}}
arcface = {"status": "ok", "recognition": {"engine": "arcface", "state": "disabled"}}
cases = [
    ("Ayonix, ready",                      both, ayonix("ready"),    True),
    ("Ayonix, still starting",             both, ayonix("starting"), False),
    ("Ayonix, failed to start",            both, ayonix("failed"),   False),
    ("Ayonix, ready, no ArcFace models",   (),   ayonix("ready"),    True),
    ("ArcFace, models there",              both, arcface,            True),
    ("ArcFace, an optional model as well", both + ("2d106det.onnx",), arcface, True),
    ("ArcFace, no models yet",             (),   arcface,            False),
    ("ArcFace, the recogniser missing",    ("det_10g.onnx",), arcface, False),
    ("ArcFace, the detector missing",      ("w600k_r50.onnx",), arcface, False),
    ("ArcFace, server reports an error",   both, {**arcface, "status": "error"}, False),
]
for what, files, payload, want in cases:
    models(*files)
    assert healthy(payload) == want, "healthcheck: %s: expected %s" % (what, "healthy" if want else "unhealthy")
server.shutdown()
server.server_close()
assert not healthy(payload), "healthcheck: an engine that does not answer must be unhealthy"
print("healthcheck: %d engine states judged correctly (Ayonix and ArcFace)" % (len(cases) + 1))
'

# ── 1b'. server.sh: --also's addresses ────────────────────
# The two helpers activate uses, taken out of server.sh as they are.
(
  eval "$(sed -n '/^also_list() {/,/^}/p; /^listen_on() {/,/^}/p' "$HERE/server.sh")"
  check() {  # check WHAT WANT GOT
    [ "$2" = "$3" ] || { echo "FAIL: --also: $1: got '$3', expected '$2'"; exit 1; }
  }
  check "two addresses, tidied" "100.112.54.44,lan.example" "$(also_list 192.168.1.18 ' 100.112.54.44, LAN.example ')"
  check "the site and repeats dropped" "10.0.0.2" "$(also_list 10.0.0.1 '10.0.0.1,10.0.0.2,10.0.0.2')"
  check "none given" "" "$(also_list 10.0.0.1 '')"
  # '$(reboot)' stays as written: that it is refused is the point.
  # shellcheck disable=SC2016
  for bad in '10.0.0.300' '1.2.3' 'https://10.0.0.2' '10.0.0.2:9443' 'fd00::1' 'a b*' '$(reboot)' '-x.example'; do
    if also_list 10.0.0.1 "$bad" >/dev/null; then echo "FAIL: --also accepted '$bad'"; exit 1; fi
  done
  check "Caddy's list, on a port of its own" "192.168.1.18:9443, 100.112.54.44:9443" "$(listen_on 192.168.1.18 9443 100.112.54.44)"
  check "Caddy's list, on 443" "frs.example.com, www.frs.example.com" "$(listen_on frs.example.com "" www.frs.example.com)"
  check "Caddy's list, the site alone" "192.168.1.18:9443" "$(listen_on 192.168.1.18 9443 "")"
)
echo "ok: --also takes IPv4 addresses and names, tidies them, refuses the rest, and Caddy answers on each"

# ── 1c. server.sh: the ArcFace models ──────────────────────
# What install-arcface does with an archive that is not the pinned pack. (The
# real pack is 290 MB and licensed for non-commercial use: it is checked by a
# real deploy, not here.) server.sh needs root; it touches only AYONIX_ROOT.
if as_root true 2>/dev/null; then
  as_root mkdir -p "$ROOT_TMP/srv/models/arcface"
  python3 - "$ROOT_TMP" <<'PY'
import sys, zipfile
d = sys.argv[1]
def pack(name, members):
    with zipfile.ZipFile(f"{d}/{name}", "w") as z:
        for member, data in members.items():
            z.writestr(member, data)
# Files with the right names and the wrong contents.
pack("wrong.zip", {"det_10g.onnx": b"not the detector", "w600k_r50.onnx": b"not the recogniser"})
# Only the optional model: the two it needs are not there.
pack("partial.zip", {"2d106det.onnx": b"x"})
# Names that try to leave the folder: the install writes to names of its own.
pack("hostile.zip", {"../../det_10g.onnx": b"x", f"{d}/abs/w600k_r50.onnx": b"x", "a/../../2d106det.onnx": b"x"})
open(f"{d}/notazip.zip", "wb").write(b"this is not a zip file")
PY
  arc() { as_root env AYONIX_ROOT="$ROOT_TMP/srv" bash "$HERE/server.sh" "$@"; }
  snapshot() { find "$ROOT_TMP/srv" -type f | sort | xargs -r sha256sum; }
  [ "$(arc arcface-status)" = missing ] || { echo "FAIL: arcface-status on an empty folder: $(arc arcface-status)"; exit 1; }
  before="$(snapshot)"
  refuses() {  # refuses ARCHIVE WORDS-THE-REFUSAL-SAYS
    local out
    if out="$(arc install-arcface --from "$ROOT_TMP/$1.zip" 2>&1)"; then echo "FAIL: install-arcface accepted $1.zip"; exit 1; fi
    case "$out" in *"$2"*"Nothing was changed"*|*"Nothing was changed"*"$2"*) ;; *) echo "FAIL: install-arcface on $1.zip said: $out"; exit 1;; esac
    [ "$(snapshot)" = "$before" ] || { echo "FAIL: install-arcface on $1.zip left files behind:"; snapshot; exit 1; }
  }
  refuses wrong "is not the file this deploy expects"
  refuses partial "is not in"
  refuses hostile "is not the file this deploy expects"
  refuses notazip "could not read the models"
  if [ -e "$ROOT_TMP/abs" ] || [ -e "$ROOT_TMP/srv/det_10g.onnx" ] || [ -e "$ROOT_TMP/srv/models/2d106det.onnx" ]; then
    echo "FAIL: a path inside an archive was written to"; exit 1
  fi
  [ "$(arc arcface-status)" = missing ] || { echo "FAIL: arcface-status after refusals: $(arc arcface-status)"; exit 1; }
  # A model that is there but is not the pinned file is reported, not trusted.
  echo "something else" | as_root tee "$ROOT_TMP/srv/models/arcface/det_10g.onnx" >/dev/null
  [ "$(arc arcface-status)" = changed ] || { echo "FAIL: arcface-status on a different det_10g.onnx: $(arc arcface-status)"; exit 1; }
  echo "ok: install-arcface refuses a wrong, partial, hostile or unreadable archive and changes nothing; arcface-status tells missing from changed"
else
  echo "skipped: server.sh needs root (or passwordless sudo) to be exercised"
fi

[ -n "$WEB_IMAGE" ] || exit 0

# ── 2. The gateway ─────────────────────────────────────────
docker network create "$NET" >/dev/null

# One Caddy answering as every service: it echoes the port it was reached on,
# the path, the Authorization header and the Host, so the test sees exactly
# what each would get.
STUB_CONFIG=':3000, :4000, :5000, :8090, :9000, :9999 {
	header Content-Type text/plain
	respond "port={http.request.local.port} path={http.request.uri} auth={http.request.header.Authorization} host={http.request.host} prefix={http.request.header.X-Forwarded-Prefix} proto={http.request.header.X-Forwarded-Proto}"
}'
docker run -d --name "$STUB" --network "$NET" -e STUB_CONFIG="$STUB_CONFIG" \
  --network-alias auth --network-alias rest --network-alias storage --network-alias functions --network-alias realtime --network-alias relay \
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
# And on ports of its own, as activate --https-port 28943 --http-port 28980
# sets it up: Caddy on the same port inside as outside.
docker run -d --name "$PORTED" --network "$NET" -p 127.0.0.1:28943:28943 -p 127.0.0.1:28980:80 \
  -e AYONIX_SITE=frs.test -e AYONIX_LISTEN=frs.test:28943 -e AYONIX_TLS=internal \
  -e ANON_KEY="$ANON" -e SERVICE_ROLE_KEY="$SERVICE" "$WEB_IMAGE" >/dev/null
# And on two addresses, as activate --site 127.0.0.1 --https-port 28944 --also
# 127.0.0.2 sets it up (a machine's LAN and Tailscale addresses, say).
docker run -d --name "$ALSO" --network "$NET" -p 127.0.0.1:28944:28944 \
  -e AYONIX_SITE=127.0.0.1 -e "AYONIX_LISTEN=127.0.0.1:28944, 127.0.0.2:28944" -e AYONIX_TLS=internal \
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
# What the console's Add NVR / AI box commands download (deploy/edge).
expect "edge devices: the install script" 200 'AYX_KEY' "$B/edge/install.sh"
expect "edge devices: the Windows script" 200 'add this Windows computer' "$B/edge/install.ps1"
expect "edge devices: the agent, with its checksum" 200 '' "$B/edge/ayonix-edge.tar.gz.sha256"
expect "edge devices: the face detector's checksum" 200 '' "$B/edge/models/yunet.onnx.sha256"
expect "edge devices: the server's own certificate authority" 200 'BEGIN CERTIFICATE' "$B/edge/ca.crt"
expect "edge devices: a missing file is a 404, not the console" 404 '' "$B/edge/gone.sh"
# The functions give the authority's fingerprint with each connection code:
# they read the public certificate on the compose network, and only that.
internal_ca="$(docker exec "$WEB" wget -qO- http://127.0.0.1:8000/edge/ca.crt 2>/dev/null || true)"
case "$internal_ca" in *"BEGIN CERTIFICATE"*) ;; *) fail "the functions cannot read the server's CA on :8000";; esac
case "$internal_ca" in *"PRIVATE KEY"*) fail "the internal CA route gave out a key";; esac
echo "ok: the server's own CA, for the functions on the compose network (no key)"
expect "/env.js points the console here, with the public key" 200 "\"supabaseUrl\": \"same-origin\", \"supabaseAnonKey\": \"$ANON\"" "$B/env.js"
expect "/env.js names the live view relay" 200 '"relayUrl": "/relay"' "$B/env.js"
expect "live view: the relay, prefix stripped, the token passed on" 200 "port=8090 path=/v1/viewer/status?camera_id=c auth=Bearer user-token" \
  -H 'Authorization: Bearer user-token' "$B/relay/v1/viewer/status?camera_id=c"
expect "live view: a device's socket reaches the relay" 200 "port=8090 path=/v1/gateway/control?token=t" "$B/relay/v1/gateway/control?token=t"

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
code="$(docker exec "$WEB" wget -q -O - http://127.0.0.1:8000/relay/health 2>&1 || true)"
case "$code" in *port=8090*) fail "the internal listener on :8000 serves the relay";; *) echo "ok: the relay is not on the internal listener";; esac

# Behind another web server, which sends the browser's scheme along.
P=http://frs.test:28780
for _ in $(seq 1 30); do [ "$("${CURL[@]}" -o /dev/null -w '%{http_code}' --resolve frs.test:28780:127.0.0.1 "$P/" || true)" = 200 ] && break; sleep 1; done
expect "behind a proxy: the console, over plain HTTP" 200 '<div id="root">' --resolve frs.test:28780:127.0.0.1 "$P/"
expect "behind a proxy: the key check still holds" 401 'Invalid API key' --resolve frs.test:28780:127.0.0.1 "$P/rest/v1/persons"
expect "behind a proxy: its https reaches the services" 200 "port=5000 path=/bucket auth= host=frs.test prefix=/storage/v1 proto=https" \
  --resolve frs.test:28780:127.0.0.1 -H 'X-Forwarded-Proto: https' "$P/storage/v1/bucket"

# On ports of its own: HTTPS where it was asked to be, and plain HTTP sending
# the browser there, port included (Caddy names the port it listens on).
Q=https://frs.test:28943
for _ in $(seq 1 30); do [ "$("${CURL[@]}" -o /dev/null -w '%{http_code}' --resolve frs.test:28943:127.0.0.1 "$Q/" || true)" = 200 ] && break; sleep 1; done
expect "on its own port: the console" 200 '<div id="root">' --resolve frs.test:28943:127.0.0.1 "$Q/"
expect "on its own port: the key check still holds" 401 'Invalid API key' --resolve frs.test:28943:127.0.0.1 "$Q/rest/v1/persons"
expect "on its own port: the services behind it" 200 "port=3000 path=/persons auth=Bearer $ANON" --resolve frs.test:28943:127.0.0.1 -H "apikey: $ANON" "$Q/rest/v1/persons"
where="$("${CURL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' --resolve frs.test:28980:127.0.0.1 http://frs.test:28980/people || true)"
case "$where" in
  "30"[178]" https://frs.test:28943/people") echo "ok: on its own port: plain HTTP redirects to $Q";;
  *) fail "on its own port: plain HTTP answered '$where', expected a redirect to $Q/people";;
esac

# On two addresses (--also): devices use the site, whose certificate the
# server's own authority vouches for; the console answers on the other
# address too (a browser warns there, as for any self-signed certificate);
# an address not in the list gets no console.
A=https://127.0.0.1:28944
for _ in $(seq 1 30); do [ "$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$A/" || true)" = 200 ] && break; sleep 1; done
"${CURL[@]}" -o "$ROOT_TMP/also-ca.crt" "$A/edge/ca.crt" || fail "--also: no certificate authority at $A/edge/ca.crt"
case "$(curl -s --noproxy "*" --max-time 5 --cacert "$ROOT_TMP/also-ca.crt" "$A/" || true)" in
  *'<div id="root">'*) echo "ok: --also: a device verifies the site's certificate against the server's authority";;
  *) fail "--also: the site's certificate did not verify against /edge/ca.crt";;
esac
expect "--also: the console on the other address" 200 '<div id="root">' --connect-to 127.0.0.2:28944:127.0.0.1:28944 https://127.0.0.2:28944/
case "$("${CURL[@]}" --connect-to 127.0.0.3:28944:127.0.0.1:28944 https://127.0.0.3:28944/ || true)" in
  *'<div id="root">'*) fail "--also: an address not in the list got the console";;
  *) echo "ok: --also: an address not in the list gets no console";;
esac
