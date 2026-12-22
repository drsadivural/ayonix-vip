#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS: install (or update) the face recognition server on this PC.
#
#   sudo ./install.sh                       on this PC's network address
#   sudo ./install.sh --domain frs.example.com
#   sudo ./install.sh --https-port 9443 --http-port 9080
#
# Ubuntu 22.04 or 24.04, x86-64, 4 CPUs and 8 GB of memory or more, 40 GB
# free. Run it from the folder it came in (the package). Running it again
# updates the server and keeps its data, its settings and its licence.
#
# Options:
#   --site ADDRESS     the address cameras, AI boxes and browsers reach this PC
#                      at (default: its own address on the network)
#   --domain NAME      serve https://NAME with a Let's Encrypt certificate
#                      (its DNS must point here, and ports 80 and 443 be open)
#   --also A[,B]       more addresses the console answers on (a second network)
#   --https-port N     the console's port (default 443)
#   --http-port N      plain HTTP, which only redirects (default 80)
#   --admin-email E    the administrator's email (default admin@ayonix.local)
#   --company NAME     the company's name in the console
#   --yes              ask nothing
# ──────────────────────────────────────────────────────────────
set -euo pipefail

say() { printf '%s\n' "$*"; }
step() { printf '\n── %s\n' "$*"; }
die() { printf '\nerror: %s\n' "$*" >&2; exit 1; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT=/opt/ayonix-frs
SITE="" DOMAIN="" ALSO="" HTTPS_PORT="" HTTP_PORT="" EMAIL="" COMPANY="" YES=""
while [ $# -gt 0 ]; do
  case "$1" in
    --site) SITE="$2"; shift 2;;
    --domain) DOMAIN="$2"; shift 2;;
    --also) ALSO="$2"; shift 2;;
    --https-port) HTTPS_PORT="$2"; shift 2;;
    --http-port) HTTP_PORT="$2"; shift 2;;
    --admin-email) EMAIL="$2"; shift 2;;
    --company) COMPANY="$2"; shift 2;;
    --yes|-y) YES=1; shift;;
    -h|--help) sed -n '2,26p' "$0"; exit 0;;
    *) die "unknown option $1 (--help)";;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run it as root: sudo $0 $*"
for f in server.tar.gz VERSION; do
  [ -f "$HERE/$f" ] || die "$f is not next to install.sh: run it from the package's folder, as it came"
done
# The saved images: zstd layers in a plain tar (older packages: a .tar.gz).
IMAGES=""
for f in images.tar images.tar.gz; do
  if [ -f "$HERE/$f" ]; then IMAGES="$HERE/$f"; break; fi
done
[ -n "$IMAGES" ] || die "images.tar is not next to install.sh: run it from the package's folder, as it came"
VERSION="$(cat "$HERE/VERSION")"
say "Ayonix FRS $VERSION"

# ── 1. This PC ─────────────────────────────────────────────
step "Checking this PC"
# Read in a subshell: os-release sets VERSION, which here is this package's.
os="$(. /etc/os-release 2>/dev/null; printf '%s:%s' "${ID:-}" "${VERSION_ID:-}")"
os_name="$(. /etc/os-release 2>/dev/null; printf '%s' "${PRETTY_NAME:-unknown}")"
case "$os" in
  ubuntu:22.04|ubuntu:24.04) say "$os_name";;
  ubuntu:*) say "warning: $os_name: made for Ubuntu 22.04 and 24.04";;
  *) die "this installs on Ubuntu 22.04 or 24.04 (this is $os_name)";;
esac
[ "$(uname -m)" = x86_64 ] || die "this package is for x86-64 PCs (Intel or AMD); this one is $(uname -m)"
cpus="$(nproc)"
mem_gb="$(awk '/MemTotal/{printf "%d", $2/1048576 + 0.5}' /proc/meminfo)"
disk_gb="$(df -BG --output=avail / | tail -1 | tr -dc 0-9)"
say "$cpus CPUs, ${mem_gb} GB memory, ${disk_gb} GB free"
[ "$cpus" -ge 4 ] || say "warning: 4 CPUs or more are recommended"
[ "$mem_gb" -ge 7 ] || say "warning: 8 GB of memory or more are recommended"
[ "$disk_gb" -ge 30 ] || die "${disk_gb} GB free on /: the server needs about 30 GB to install and more for its data"
grep -qw avx2 /proc/cpuinfo || say "warning: this CPU has no AVX2: the Ayonix engine needs it"
if [ -f "$HERE/SHA256SUMS" ]; then
  say "checking the package's files"
  (cd "$HERE" && sha256sum -c --quiet SHA256SUMS) || die "the package is damaged or incomplete: copy it again"
fi

# Where cameras, AI boxes and browsers reach this PC.
if [ -n "$DOMAIN" ]; then
  SITE="$DOMAIN"; TLS=acme
else
  TLS=internal
  if [ -z "$SITE" ]; then
    SITE="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1)"
    [ -n "$SITE" ] || SITE="$(hostname -I 2>/dev/null | awk '{print $1}')"
    [ -n "$SITE" ] || die "could not find this PC's network address: give it, --site 192.168.1.20"
  fi
fi
say "the console will be at https://$SITE${HTTPS_PORT:+:$HTTPS_PORT}"
if [ -z "$YES" ] && [ -t 0 ]; then
  printf 'Install Ayonix FRS %s here? [Y/n] ' "$VERSION"
  read -r answer
  case "$answer" in ''|y|Y|yes|Yes) ;; *) die "stopped: nothing was changed";; esac
fi

# ── 2. The server's files ──────────────────────────────────
step "Installing the server's files in $ROOT"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
tar -xzf "$HERE/server.tar.gz" -C "$WORK"
TAG="$(cat "$WORK/server/TAG")"
SKIP_JWT="$(cat "$WORK/server/skip-jwt")"
mkdir -p "$ROOT"
# The previous version's files go; the data (Docker volumes), .env, the
# administrator's login and the models stay.
for d in bin supabase functions migrations relay installer; do
  rm -rf "${ROOT:?}/$d"
  cp -R "$WORK/server/$d" "$ROOT/$d"
done
cp "$WORK/server/compose.yml" "$ROOT/compose.yml"
chmod 755 "$ROOT/bin/server.sh"
printf '%s\n' "$VERSION" > "$ROOT/VERSION"

# ── 3. Docker and the secrets ──────────────────────────────
step "Docker, and this server's own keys"
prepare=(prepare)
[ -n "$EMAIL" ] && prepare+=(--admin-email "$EMAIL")
[ -n "$COMPANY" ] && prepare+=(--company "$COMPANY")
"$ROOT/bin/server.sh" "${prepare[@]}" < /dev/null

# ── 4. The images ──────────────────────────────────────────
step "Loading the images (a few minutes)"
rm -rf "$ROOT/images"
mkdir -p "$ROOT/images"
case "$IMAGES" in
  *.gz) tar -xzf "$IMAGES" -C "$ROOT/images";;
  *) tar -xf "$IMAGES" -C "$ROOT/images";;
esac
say "$(du -sh "$ROOT/images" | cut -f1) of images"

# ── 5. The engine ──────────────────────────────────────────
ENGINE=ayonix
if [ -f "$HERE/engine/ayonix_frs_1n.tar.gz" ]; then
  if [ "$("$ROOT/bin/server.sh" engine-status < /dev/null)" = ok ] && cmp -s \
       <(tar -xzOf "$HERE/engine/ayonix_frs_1n.tar.gz" ayonix_frs_1n/SHA256SUMS 2>/dev/null) "$ROOT/models/ayonix_frs_1n/SHA256SUMS"; then
    say "the Ayonix FRS engine: already installed"
  else
    step "Installing the Ayonix FRS engine"
    "$ROOT/bin/server.sh" install-engine "$HERE/engine/ayonix_frs_1n.tar.gz" < /dev/null
  fi
elif [ "$("$ROOT/bin/server.sh" engine-status < /dev/null)" != ok ]; then
  if [ -d "$HERE/arcface" ]; then
    ENGINE=arcface
  else
    die "the package has no engine and none is installed: put the Ayonix FRS engine package in engine/ayonix_frs_1n.tar.gz (from Ayonix) and run this again"
  fi
fi
if [ -d "$HERE/arcface" ]; then
  mkdir -p "$ROOT/models/arcface"
  # The encrypted container (models.AyonixMLW) when the build made one, else
  # the plain .onnx files; the engine prefers the container.
  cp "$HERE/arcface/"*.onnx "$ROOT/models/arcface/" 2>/dev/null || true
  cp "$HERE/arcface/"*.AyonixMLW "$ROOT/models/arcface/" 2>/dev/null || true
fi

# ── 6. Start it ────────────────────────────────────────────
step "Starting Ayonix FRS $VERSION"
activate=(activate "$TAG" --site "$SITE" --tls "$TLS" --engine "$ENGINE" --skip-jwt "$SKIP_JWT")
[ -n "$HTTPS_PORT" ] && activate+=(--https-port "$HTTPS_PORT")
[ -n "$HTTP_PORT" ] && activate+=(--http-port "$HTTP_PORT")
[ -n "$ALSO" ] && activate+=(--also "$ALSO")
"$ROOT/bin/server.sh" "${activate[@]}" < /dev/null
# The images are loaded: their copy on disk is not needed any more.
rm -rf "$ROOT/images"
mkdir -p "$ROOT/images"

URL="$(sed -n 's/^PUBLIC_URL=//p' "$ROOT/.env" | tail -n1)"
EMAIL_NOW="$(sed -n 1p "$ROOT/admin-login")"
cat <<EOF

Ayonix FRS $VERSION is installed.

  Console:   ${URL:-https://$SITE}
  Sign in:   $EMAIL_NOW, with the password from: sudo ayonix-frs login
             (change it in the console: your name, top right, Change password)

  The licence: open the console's License page, copy this machine's code and
  send it to Ayonix. Paste the licence key you get back on the same page.

  Manage it with: sudo ayonix-frs status | logs | backup | login
EOF
[ "$TLS" = internal ] && say "  (The certificate is the server's own: the browser warns once. Use --domain for a trusted one.)"
command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active" \
  && say "  The firewall (ufw) is on: allow the console's port, e.g. sudo ufw allow ${HTTPS_PORT:-443}/tcp"
exit 0
