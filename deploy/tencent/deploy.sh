#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Deploy Ayonix FRS (engine, server and console) to a Tencent Cloud server.
#
#   TENCENT_HOST=203.0.113.10 deploy/tencent/deploy.sh [--domain frs.example.com]
#
# Runs from a checkout with Docker, ssh, rsync and curl: the deploy-tencent
# workflow, or your own machine. The server needs only SSH as a user with
# passwordless sudo (`ubuntu` on Tencent's Ubuntu images); Docker is
# installed on it the first time.
#
# Images are built here and copied over, rather than pulled or built on the
# server, so the server never has to reach Docker Hub, npm or PyPI, all of
# which can be slow or blocked from mainland China. They travel as the layers
# of `docker save`, through rsync, so a redeploy sends only the layers that
# changed (usually the app's own code, a few MB).
#
# Options:
#   --domain NAME     serve https://NAME with a Let's Encrypt certificate. Its
#                     DNS A record must already point at the server. Without
#                     a domain the console is https://<server IP> with a
#                     self-signed certificate (the browser warns once).
#   --update-engine   reinstall the engine package even if the server has it
#   --tag TAG         image tag (default: the commit, -dirty if modified)
#   --skip-build      use ayonix-frs/{server,ui}:TAG already built here
#
# Environment:
#   TENCENT_HOST            the server's public IP or name (required)
#   TENCENT_SSH_USER        default ubuntu
#   TENCENT_SSH_PORT        default 22
#   AYONIX_FRS_PACKAGE_URL  where to download ayonix_frs_1n-<ver>.tar.gz;
#                           needed only while the server lacks the engine.
#                           A Google Drive share link works.
#   FRS_CONSOLE_USER        the console's sign-in name (default admin)
#   FRS_CONSOLE_PASSWORD    its password; if unset the server makes one, and
#                           `sudo ayonix-frs login` on the server shows it
# ──────────────────────────────────────────────────────────────
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
REMOTE_ROOT=/opt/ayonix-frs
CADDY_IMAGE=caddy:2.10-alpine

DOMAIN="${AYONIX_DOMAIN:-}"
UPDATE_ENGINE=""
TAG=""
SKIP_BUILD=""
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2;;
    --update-engine) UPDATE_ENGINE=1; shift;;
    --tag) TAG="${2:?--tag needs a value}"; shift 2;;
    --skip-build) SKIP_BUILD=1; shift;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 0;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 64;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

HOST="${TENCENT_HOST:?set TENCENT_HOST to the public IP or name of the server}"
SSH_USER="${TENCENT_SSH_USER:-ubuntu}"
SSH_PORT="${TENCENT_SSH_PORT:-22}"
CONSOLE_USER="${FRS_CONSOLE_USER:-admin}"
DEST="$SSH_USER@$HOST"

if [ -n "$DOMAIN" ]; then
  DOMAIN="$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')"
  [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] \
    || die "--domain wants a host name like frs.example.com, not '$DOMAIN'"
fi

for tool in docker ssh rsync curl tar; do
  command -v "$tool" >/dev/null || die "$tool is needed here"
done

SSH=(ssh -p "$SSH_PORT" -o BatchMode=yes -o ServerAliveInterval=30 -o ConnectTimeout=20)
RSYNC=(rsync -rlt --partial-dir=.rsync-partial --rsync-path="sudo rsync" -e "${SSH[*]}")
remote() { "${SSH[@]}" "$DEST" "$@"; }
# server.sh as root. Its stdin is ours, so callers choose what it reads.
on_server() { remote sudo -n bash "$REMOTE_ROOT/bin/server.sh" "$@"; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ -z "$TAG" ]; then
  TAG="$(git -C "$REPO" rev-parse --short=12 HEAD)"
  [ -n "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] && TAG="$TAG-dirty"
fi

# ── 1. The server answers, and can sudo ─────────────────────
step "Connecting to $DEST"
remote true </dev/null \
  || die "could not log in to $DEST on port $SSH_PORT with the SSH key"
remote 'sudo -n true' </dev/null \
  || die "$SSH_USER cannot sudo without a password on $HOST. Use a user that can (on Tencent's Ubuntu images, ubuntu)."
# shellcheck disable=SC2016  # expands on the server
remote '. /etc/os-release && echo "$PRETTY_NAME, $(nproc) CPUs, $(free -g | awk "/Mem:/{print \$2}") GB RAM, $(df -h --output=avail / | tail -1 | tr -d " ") free"' </dev/null

# ── 2. Build ────────────────────────────────────────────────
if [ -z "$SKIP_BUILD" ]; then
  step "Building ayonix-frs/server:$TAG and ayonix-frs/ui:$TAG"
  docker build -f "$REPO/docker/Dockerfile.offline" -t "ayonix-frs/server:$TAG" "$REPO"
  docker build -f "$REPO/docker/Dockerfile.ui" -t "ayonix-frs/ui:$TAG" \
    --build-arg VITE_OFFLINE_MODE=true --build-arg VITE_API_BASE= "$REPO"
fi
IMAGES=("ayonix-frs/server:$TAG" "ayonix-frs/ui:$TAG")
for image in "${IMAGES[@]}"; do
  docker image inspect "$image" >/dev/null 2>&1 || die "$image is not built here"
done
if [ -n "$DOMAIN" ]; then
  docker image inspect "$CADDY_IMAGE" >/dev/null 2>&1 || docker pull -q "$CADDY_IMAGE"
  IMAGES+=("$CADDY_IMAGE")
fi

# ── 3. The server's compose file ────────────────────────────
# Rendered here so the server runs one plain file, whatever Compose version it
# has. ${...} stay as written, for the server's .env to fill in.
step "Rendering compose.yml"
mkdir -p "$WORK/stage/bin"
compose_files=(-f "$REPO/docker/docker-compose.offline.yml" -f "$HERE/compose.tencent.yml")
[ -n "$DOMAIN" ] && compose_files+=(-f "$HERE/compose.domain.yml")
(cd "$REPO/docker" && docker compose -p ayonix-frs "${compose_files[@]}" config --no-interpolate --no-path-resolution) \
  > "$WORK/stage/compose.yml"
cp "$HERE/server.sh" "$WORK/stage/bin/server.sh"
cp "$HERE/Caddyfile" "$WORK/stage/Caddyfile"
cp "$REPO/docker/.env.offline" "$WORK/stage/env.defaults"

# ── 4. Prepare the server ───────────────────────────────────
# tar over ssh rather than rsync: a fresh server may not have rsync until
# prepare installs it.
step "Preparing the server"
tar -C "$WORK/stage" -cf - compose.yml Caddyfile env.defaults bin | remote "sudo -n mkdir -p $REMOTE_ROOT && sudo -n tar -xf - -C $REMOTE_ROOT --no-same-owner"
printf '%s\n' "${FRS_CONSOLE_PASSWORD:-}" | on_server prepare "$CONSOLE_USER"

# ── 5. The engine package ───────────────────────────────────
engine="$(on_server engine-status </dev/null)"
RECREATE=""
if [ "$engine" != ok ] || [ -n "$UPDATE_ENGINE" ]; then
  url="${AYONIX_FRS_PACKAGE_URL:-}"
  if [ -z "$url" ] && [ "$engine" = ok ]; then
    die "--update-engine needs AYONIX_FRS_PACKAGE_URL: where to download the new package"
  fi
  [ -n "$url" ] || die "the server has no usable Ayonix FRS engine ($engine). Set AYONIX_FRS_PACKAGE_URL to the package (ayonix_frs_1n-<ver>.tar.gz), or copy it to the server yourself and run: sudo ayonix-frs install-engine <file>"
  # A Drive share link opens a web page; this is the file behind it. confirm=t
  # skips the "can't scan this file for viruses" page large files get.
  if [[ "$url" =~ drive\.google\.com/(file/d/|open\?id=|uc\?.*id=)([A-Za-z0-9_-]+) ]]; then
    url="https://drive.usercontent.google.com/download?id=${BASH_REMATCH[2]}&export=download&confirm=t"
  fi
  step "Downloading the engine package"
  curl -fsSL --retry 3 --retry-delay 5 -o "$WORK/engine.tar.gz" "$url"
  gzip -t "$WORK/engine.tar.gz" 2>/dev/null \
    || die "AYONIX_FRS_PACKAGE_URL did not return a .tar.gz ($(file -b "$WORK/engine.tar.gz" 2>/dev/null | cut -c1-60)). For Drive, the file must be shared as 'Anyone with the link'."
  step "Uploading the engine package ($(du -h "$WORK/engine.tar.gz" | cut -f1))"
  "${RSYNC[@]}" --info=progress2 "$WORK/engine.tar.gz" "$DEST:$REMOTE_ROOT/incoming/engine.tar.gz"
  on_server install-engine "$REMOTE_ROOT/incoming/engine.tar.gz" </dev/null
  rm -f "$WORK/engine.tar.gz"
  RECREATE=1
else
  echo "engine package: already installed"
fi

# ── 6. Ship the images ──────────────────────────────────────
# docker save writes each layer as a file named by its digest. Unpacked and
# rsynced against the previous deploy's copy, only new layers cross the wire;
# --delete drops the ones no image uses any more.
step "Shipping ${IMAGES[*]}"
mkdir -p "$WORK/images"
docker save "${IMAGES[@]}" | tar -xf - -C "$WORK/images"
echo "$(du -sh "$WORK/images" | cut -f1) of layers; sending what the server does not have"
"${RSYNC[@]}" --checksum --delete -z --info=stats1 "$WORK/images/" "$DEST:$REMOTE_ROOT/images/"
rm -rf "$WORK/images"

# ── 7. Start it ─────────────────────────────────────────────
step "Starting $TAG"
activate=(activate "$TAG")
[ -n "$DOMAIN" ] && activate+=(--domain "$DOMAIN" --caddy-image "$CADDY_IMAGE")
[ -n "$RECREATE" ] && activate+=(--recreate)
on_server "${activate[@]}" </dev/null

# ── 8. From the outside ─────────────────────────────────────
step "Checking from outside the server"
if [ -n "$DOMAIN" ]; then URL="https://$DOMAIN"; TLS=(); else URL="https://$HOST"; TLS=(-k); fi
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "${TLS[@]}" "$URL/" || true)"
case "$code" in
  401) echo "$URL asks for the sign-in";;
  000) die "$URL did not answer. Open TCP 80 and 443 in the server's firewall (Lighthouse) or security group (CVM)${DOMAIN:+, and check the A record for $DOMAIN points at $HOST}.";;
  *) die "$URL answered HTTP $code without a password; expected 401";;
esac
if curl -s -o /dev/null --max-time 5 "http://$HOST:8100/health"; then
  die "port 8100 answers from the internet. Nothing in this deploy publishes it; find what does, and close it in the security group."
fi
echo "port 8100 is closed to the internet"

# Says where the password is, never what it is.
if [ -n "${FRS_CONSOLE_PASSWORD:-}" ]; then
  where="the FRS_CONSOLE_PASSWORD secret"
else
  where="the password from: ssh $DEST sudo ayonix-frs login"
fi
cat <<EOF

Deployed $TAG to $HOST.

  Console:  $URL
  Sign in:  $CONSOLE_USER, with $where
EOF
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Ayonix FRS deployed to Tencent Cloud"
    echo
    echo "| | |"
    echo "|---|---|"
    echo "| Console | $URL |"
    echo "| Version | \`$TAG\` |"
    echo "| Sign in | \`$CONSOLE_USER\`, with $where |"
    if [ -z "$DOMAIN" ]; then
      echo "| Certificate | self-signed: the browser warns once. Deploy with a domain for a trusted one. |"
    fi
  } >> "$GITHUB_STEP_SUMMARY"
fi
