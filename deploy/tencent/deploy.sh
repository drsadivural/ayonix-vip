#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Deploy Ayonix FRS to one Linux server (a Tencent Cloud Lighthouse or CVM
# instance, or any Ubuntu machine): the console, its own database, sign-in,
# file storage and edge functions (self-hosted Supabase), and the FRS engine.
#
#   From a machine with Docker that can SSH to the server:
#     TENCENT_HOST=203.0.113.10 deploy/tencent/deploy.sh --domain frs.example.com
#
#   On the server itself, from a checkout of this repository:
#     sudo deploy/tencent/deploy.sh --local --domain frs.example.com
#
# The server needs Ubuntu (22.04 or 24.04), 4 CPUs and 8 GB of memory or
# more, 40 GB free disk, TCP 80 and 443 open, and a user with passwordless
# sudo (`ubuntu` on Tencent's images). Docker is installed on it the first
# time. Every secret is generated on the server and stays there.
#
# Options:
#   --domain NAME     serve https://NAME with a Let's Encrypt certificate. Its
#                     DNS A record must point at the server first. Without a
#                     domain the console is https://<server IP> on a
#                     self-signed certificate (the browser warns once).
#   --local           deploy to this machine, as root, instead of over SSH
#   --behind-proxy PORT
#                     the server already runs a web server on 80/443 (Caddy,
#                     nginx) for other sites: the console listens on
#                     127.0.0.1:PORT instead, and that web server forwards
#                     --domain to it (the deploy prints the lines to add)
#   --https-port N    serve the console on https://<IP>:N instead of 443, for
#                     a machine where another program holds 80 and 443 and
#                     cannot forward to the console (IIS on Windows, say). An
#                     IP address only: a domain's certificate needs 80 and
#                     443. Later deploys keep the port; --https-port 443 goes
#                     back
#   --http-port N     where plain HTTP, which only redirects to the console,
#                     listens instead of 80
#   --studio-port N   Supabase Studio's port on the server's loopback instead
#                     of 3000
#   --also A[,B]      more addresses the console answers on, on the same
#                     port: another IP of the server (its Tailscale address,
#                     say) or another name. Devices and links keep the
#                     server's own address (TENCENT_HOST or --domain), which
#                     its devices must reach: on a machine with a LAN and a
#                     Tailscale address, deploy with the LAN address and give
#                     the Tailscale one here. Later deploys keep them;
#                     --also none removes them
#   --engine NAME     the face recogniser: ayonix (the Ayonix FRS package;
#                     x86-64 servers only) or arcface (InsightFace's models,
#                     fetched and verified for you; any server, ARM too).
#                     Default: what the server already runs, else ayonix.
#                     People enrolled under one engine are not matched by the
#                     other: they must be enrolled again after a switch.
#   --update-engine   reinstall the Ayonix engine package even if the server
#                     has it
#   --tag TAG         image tag (default: the commit, -dirty if modified)
#   --skip-build      use ayonix-frs/{server,web}:TAG already built here
#
# Environment:
#   TENCENT_HOST            the server's public IP or name (required, except
#                           with --local)
#   TENCENT_SSH_USER        default ubuntu
#   TENCENT_SSH_PORT        default 22
#   AYONIX_FRS_PACKAGE_URL  where to download ayonix_frs_1n-<ver>.tar.gz;
#                           needed only while the server lacks the engine.
#                           A Google Drive share link works.
#   AYONIX_ARCFACE_FILE     with --engine arcface: a buffalo_l.zip on this
#                           machine, to upload. Only for a server that can't
#                           download it from GitHub itself.
#   FRS_ADMIN_EMAIL         the console administrator's email (default
#                           admin@ayonix.local)
#   FRS_ADMIN_PASSWORD      its password, 8 characters or more; if unset the
#                           server makes one: `sudo ayonix-frs login` shows it
#   FRS_COMPANY             the administrator's organisation (default Ayonix)
# ──────────────────────────────────────────────────────────────
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
REMOTE_ROOT=/opt/ayonix-frs

DOMAIN="${AYONIX_DOMAIN:-}"
LOCAL=""
PROXY_PORT=""
HTTPS_PORT=""
HTTP_PORT=""
STUDIO_PORT=""
ALSO=""
ENGINE_CHOICE=""
UPDATE_ENGINE=""
TAG=""
SKIP_BUILD=""
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2;;
    --local) LOCAL=1; shift;;
    --behind-proxy) PROXY_PORT="${2:?--behind-proxy needs the local port, e.g. 8780}"; shift 2;;
    --https-port) HTTPS_PORT="${2:?--https-port needs a port number}"; shift 2;;
    --http-port) HTTP_PORT="${2:?--http-port needs a port number}"; shift 2;;
    --studio-port) STUDIO_PORT="${2:?--studio-port needs a port number}"; shift 2;;
    --also) ALSO="${2:?--also needs addresses, comma-separated, or none}"; shift 2;;
    --engine) ENGINE_CHOICE="${2:?--engine is ayonix or arcface}"; shift 2;;
    --update-engine) UPDATE_ENGINE=1; shift;;
    --tag) TAG="${2:?--tag needs a value}"; shift 2;;
    --skip-build) SKIP_BUILD=1; shift;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 0;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 64;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

case "$ENGINE_CHOICE" in ""|ayonix|arcface) ;; *) die "--engine is ayonix or arcface, not '$ENGINE_CHOICE'";; esac
for port in "$HTTPS_PORT" "$HTTP_PORT" "$STUDIO_PORT"; do
  [ -z "$port" ] || { [[ "$port" =~ ^[0-9]+$ ]] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ]; } \
    || die "a port is a number from 1 to 65535, not '$port'"
done
# Checked again on the server, which also knows the ports earlier deploys
# chose; here only so a mistake fails before the build.
if [ -n "$PROXY_PORT" ] && [ -n "$HTTPS_PORT$HTTP_PORT" ]; then
  die "--https-port and --http-port serve the console directly; behind another web server (--behind-proxy) it has neither"
fi
if [ -n "$PROXY_PORT" ] && [ -n "$ALSO" ] && [ "$ALSO" != none ]; then
  die "--also: behind another web server (--behind-proxy), that server answers for its addresses"
fi
# Checked again on the server (activate); here only so a typing mistake fails before the build.
[ -z "$ALSO" ] || [[ "$ALSO" =~ ^[A-Za-z0-9.,\ -]+$ ]] || die "--also wants IP addresses or host names, comma-separated (or none), not '$ALSO'"
if [ -n "$DOMAIN" ] && { [ "${HTTPS_PORT:-443}" != 443 ] || [ "${HTTP_PORT:-80}" != 80 ]; }; then
  die "a domain's certificate needs ports 80 and 443. On other ports, serve the IP address (no --domain), or put the domain behind the web server that has them (--behind-proxy)"
fi

if [ -n "$DOMAIN" ]; then
  DOMAIN="$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')"
  [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] \
    || die "--domain wants a host name like frs.example.com, not '$DOMAIN'"
fi

for tool in docker curl tar awk rsync; do
  command -v "$tool" >/dev/null || die "$tool is needed here"
done

HOST="${TENCENT_HOST:-}"
if [ -n "$LOCAL" ]; then
  [ "$(id -u)" -eq 0 ] || die "--local runs as root: sudo $0 --local ..."
  if [ -z "$DOMAIN" ] && [ -z "$HOST" ]; then
    # Tencent Cloud's metadata service knows the public address; the
    # machine's own interfaces only have the private one.
    HOST="$(curl -sf --max-time 3 http://metadata.tencentyun.com/latest/meta-data/public-ipv4 || true)"
    [ -n "$HOST" ] || die "give --domain, or the server's public IP as TENCENT_HOST"
  fi
  DEST="this machine"
  # Run a shell command line as root, here.
  as_root() { bash -c "$1"; }
else
  command -v ssh >/dev/null || die "ssh is needed here"
  [ -n "$HOST" ] || die "set TENCENT_HOST to the public IP or name of the server (or run this on the server with --local)"
  SSH_USER="${TENCENT_SSH_USER:-ubuntu}"
  SSH_PORT="${TENCENT_SSH_PORT:-22}"
  DEST="$SSH_USER@$HOST"
  SSH=(ssh -p "$SSH_PORT" -o BatchMode=yes -o ServerAliveInterval=30 -o ConnectTimeout=20)
  as_root() { "${SSH[@]}" "$DEST" sudo -n bash -c "$(printf '%q' "$1")"; }
fi
SITE="${DOMAIN:-$HOST}"
TLS=acme
[ -n "$DOMAIN" ] || TLS=internal
if [ -n "$PROXY_PORT" ]; then
  [ -n "$DOMAIN" ] || die "--behind-proxy needs --domain: the name the front web server forwards"
  [[ "$PROXY_PORT" =~ ^[0-9]+$ ]] || die "--behind-proxy wants a port number, not '$PROXY_PORT'"
  TLS=proxy
fi

# server.sh as root. Its stdin is ours, so callers choose what it reads.
on_server() { as_root "bash $REMOTE_ROOT/bin/server.sh $(printf '%q ' "$@")"; }

# Copy a local directory's contents to one on the server, deleting what is
# no longer there. rsync sends only what changed.
sync_dir() {
  local from="$1" to="$2"
  shift 2
  if [ -n "$LOCAL" ]; then
    mkdir -p "$to"
    rsync -rlt --delete "$@" "$from/" "$to/"
  else
    rsync -rlt --delete --partial-dir=.rsync-partial --rsync-path="sudo rsync" -e "${SSH[*]}" "$@" "$from/" "$DEST:$to/"
  fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ -z "$TAG" ]; then
  TAG="$(git -C "$REPO" rev-parse --short=12 HEAD)"
  [ -n "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] && TAG="$TAG-dirty"
fi

# ── 1. The server answers, and can sudo ─────────────────────
step "Connecting to $DEST"
if [ -z "$LOCAL" ]; then
  "${SSH[@]}" "$DEST" true </dev/null \
    || die "could not log in to $DEST on port $SSH_PORT with the SSH key"
  "${SSH[@]}" "$DEST" 'sudo -n true' </dev/null \
    || die "$SSH_USER cannot sudo without a password on $HOST. Use a user that can (on Tencent's Ubuntu images, ubuntu)."
fi
# shellcheck disable=SC2016  # expands on the server
as_root '. /etc/os-release && echo "$PRETTY_NAME, $(nproc) CPUs, $(free -g | awk "/Mem:/{print \$2}") GB RAM, $(df -h --output=avail / | tail -1 | tr -d " ") free"' </dev/null

# ── 2. Build ────────────────────────────────────────────────
IMAGES=("ayonix-frs/server:$TAG" "ayonix-frs/web:$TAG")
if [ -z "$SKIP_BUILD" ]; then
  step "Building ${IMAGES[*]}"
  docker build -f "$REPO/docker/Dockerfile.offline" -t "ayonix-frs/server:$TAG" "$REPO"
  docker build -f "$HERE/web.Dockerfile" -t "ayonix-frs/web:$TAG" "$REPO"
fi
for image in "${IMAGES[@]}"; do
  docker image inspect "$image" >/dev/null 2>&1 || die "$image is not built here"
done

# ── 3. What the server runs ─────────────────────────────────
step "Staging the configuration, functions and migrations"
mkdir -p "$WORK/stage/bin" "$WORK/functions" "$WORK/migrations"
cp "$HERE/compose.yml" "$WORK/stage/compose.yml"
cp "$HERE/server.sh" "$HERE/test-isolation.py" "$WORK/stage/bin/"
cp -R "$HERE/supabase" "$WORK/supabase"
rm -rf "$WORK/supabase/functions"
# The directory the functions runtime serves: Supabase's router (main) and
# this repository's functions beside it.
cp -R "$HERE/supabase/functions/." "$WORK/functions/"
cp -R "$REPO/supabase/functions/." "$WORK/functions/"
cp "$REPO"/supabase/migrations/*.sql "$WORK/migrations/"
# The live view relay (compose.yml, service relay): its program, without
# what only the tests read.
mkdir -p "$WORK/relay"
cp "$HERE/relay/main.ts" "$HERE/relay/relay.ts" "$WORK/relay/"
# The device installer (compose.yml, service installer), likewise.
mkdir -p "$WORK/installer"
cp "$HERE/installer/main.ts" "$HERE/installer/installer.ts" "$HERE/installer/https.ts" "$WORK/installer/"
# verify_jwt = false in config.toml: these check their callers themselves
# (API keys, webhook signatures), as on the hosted platform.
SKIP_JWT="$(awk '/^\[functions\./{n=$0; sub(/^\[functions\./,"",n); sub(/\].*/,"",n); next} /^\[/{n=""} n!="" && /^[[:space:]]*verify_jwt[[:space:]]*=[[:space:]]*false/{print n}' \
  "$REPO/supabase/config.toml" | sort | paste -sd, -)"
echo "$(find "$WORK/functions" -mindepth 1 -maxdepth 1 -type d ! -name _shared ! -name main | wc -l) functions, $(find "$WORK/migrations" -name '*.sql' | wc -l) migrations"

# ── 4. Prepare the server ───────────────────────────────────
# tar rather than rsync for this first part: a fresh server may not have
# rsync until prepare installs it.
step "Preparing the server"
tar -C "$WORK/stage" -cf - compose.yml bin \
  | as_root "mkdir -p $REMOTE_ROOT && tar -xf - -C $REMOTE_ROOT --no-same-owner && chmod 755 $REMOTE_ROOT/bin/server.sh $REMOTE_ROOT/bin/test-isolation.py"
prepare=(prepare)
[ -n "${FRS_ADMIN_EMAIL:-}" ] && prepare+=(--admin-email "$FRS_ADMIN_EMAIL")
[ -n "${FRS_COMPANY:-}" ] && prepare+=(--company "$FRS_COMPANY")
printf '%s\n' "${FRS_ADMIN_PASSWORD:-}" | on_server "${prepare[@]}"
sync_dir "$WORK/supabase" "$REMOTE_ROOT/supabase"
sync_dir "$WORK/functions" "$REMOTE_ROOT/functions"
sync_dir "$WORK/migrations" "$REMOTE_ROOT/migrations"
sync_dir "$WORK/relay" "$REMOTE_ROOT/relay"
sync_dir "$WORK/installer" "$REMOTE_ROOT/installer"

# ── 5. The engine ───────────────────────────────────────────
# The recogniser this server runs: the one asked for, else the one it has.
FACE_ENGINE="${ENGINE_CHOICE:-$(on_server engine </dev/null)}"
# An engine that runs elsewhere (sudo ayonix-frs use-engine --url) has its
# files there: nothing to install here.
ENGINE_URL="$(on_server engine-url </dev/null)"
echo "recognition engine: $FACE_ENGINE${ENGINE_URL:+, on the engine at $ENGINE_URL}"
engine="$(on_server engine-status </dev/null)"
RECREATE=""
if [ -n "$ENGINE_URL" ]; then
  echo "it runs elsewhere; this deploy leaves it be (sudo ayonix-frs use-engine $FACE_ENGINE --local runs it here again)"
elif [ "$FACE_ENGINE" = arcface ]; then
  # Models, not a package: they go into a folder the engine container already
  # has mounted, and the engine is recreated anyway when its engine setting
  # changes, so nothing else restarts.
  if [ "$(on_server arcface-status </dev/null)" = ok ]; then
    echo "ArcFace models: already installed"
  elif [ -n "${AYONIX_ARCFACE_FILE:-}" ]; then
    [ -f "$AYONIX_ARCFACE_FILE" ] || die "AYONIX_ARCFACE_FILE: no such file: $AYONIX_ARCFACE_FILE"
    step "Uploading the ArcFace models ($(du -h "$AYONIX_ARCFACE_FILE" | cut -f1))"
    mkdir -p "$WORK/incoming"
    cp "$AYONIX_ARCFACE_FILE" "$WORK/incoming/buffalo_l.zip"
    sync_dir "$WORK/incoming" "$REMOTE_ROOT/incoming" --info=progress2
    rm -f "$WORK/incoming/buffalo_l.zip"
    on_server install-arcface --from "$REMOTE_ROOT/incoming/buffalo_l.zip" </dev/null
  else
    step "Installing the ArcFace models (the server downloads them from GitHub and checks them)"
    on_server install-arcface </dev/null
  fi
elif [ "$engine" != ok ] || [ -n "$UPDATE_ENGINE" ]; then
  url="${AYONIX_FRS_PACKAGE_URL:-}"
  if [ -z "$url" ] && [ "$engine" = ok ]; then
    die "--update-engine needs AYONIX_FRS_PACKAGE_URL: where to download the new package"
  fi
  [ -n "$url" ] || die "the server has no usable Ayonix FRS engine ($engine). Set AYONIX_FRS_PACKAGE_URL to the package (ayonix_frs_1n-<ver>.tar.gz), or copy it to the server yourself and run: sudo ayonix-frs install-engine <file>. Or run on ArcFace for now: --engine arcface"
  # A Drive share link opens a web page; this is the file behind it. confirm=t
  # skips the "can't scan this file for viruses" page large files get.
  if [[ "$url" =~ drive\.google\.com/(file/d/|open\?id=|uc\?.*id=)([A-Za-z0-9_-]+) ]]; then
    url="https://drive.usercontent.google.com/download?id=${BASH_REMATCH[2]}&export=download&confirm=t"
  fi
  step "Downloading the engine package"
  mkdir -p "$WORK/incoming"
  curl -fsSL --retry 3 --retry-delay 5 -o "$WORK/incoming/engine.tar.gz" "$url"
  gzip -t "$WORK/incoming/engine.tar.gz" 2>/dev/null \
    || die "AYONIX_FRS_PACKAGE_URL did not return a .tar.gz ($(file -b "$WORK/incoming/engine.tar.gz" 2>/dev/null | cut -c1-60)). For Drive, the file must be shared as 'Anyone with the link'."
  step "Uploading the engine package ($(du -h "$WORK/incoming/engine.tar.gz" | cut -f1))"
  sync_dir "$WORK/incoming" "$REMOTE_ROOT/incoming" --info=progress2
  rm -f "$WORK/incoming/engine.tar.gz"
  on_server install-engine "$REMOTE_ROOT/incoming/engine.tar.gz" </dev/null
  RECREATE=1
else
  echo "engine package: already installed"
fi

# ── 6. The images ───────────────────────────────────────────
# The Supabase images come from their public registry (ghcr.io); the server
# pulls them itself if it can, and otherwise they travel with ours.
step "Supabase images"
if ! on_server pull </dev/null; then
  echo "the server could not pull them; sending them from here"
  while read -r image; do
    docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image"
    IMAGES+=("$image")
  done < <(sed -n 's/^ *image: *\([^ ]*\).*/\1/p' "$HERE/compose.yml" | grep -v '^ayonix-frs/' | sort -u)
fi
if [ -n "$LOCAL" ]; then
  echo "images: built on this machine"
else
  # docker save writes each layer as a file named by its digest. Unpacked and
  # rsynced against the previous deploy's copy, only new layers cross the
  # wire; --delete drops the ones no image uses any more.
  step "Shipping ${IMAGES[*]}"
  mkdir -p "$WORK/images"
  docker save "${IMAGES[@]}" | tar -xf - -C "$WORK/images"
  echo "$(du -sh "$WORK/images" | cut -f1) of layers; sending what the server does not have"
  sync_dir "$WORK/images" "$REMOTE_ROOT/images" --checksum -z --info=stats1
  rm -rf "$WORK/images"
fi

# ── 7. Start it ─────────────────────────────────────────────
step "Starting $TAG"
activate=(activate "$TAG" --site "$SITE" --tls "$TLS" --engine "$FACE_ENGINE" --skip-jwt "$SKIP_JWT")
[ -n "$PROXY_PORT" ] && activate+=(--port "$PROXY_PORT")
[ -n "$HTTPS_PORT" ] && activate+=(--https-port "$HTTPS_PORT")
[ -n "$HTTP_PORT" ] && activate+=(--http-port "$HTTP_PORT")
[ -n "$STUDIO_PORT" ] && activate+=(--studio-port "$STUDIO_PORT")
[ -n "$ALSO" ] && activate+=(--also "$ALSO")
[ -n "$RECREATE" ] && activate+=(--recreate)
on_server "${activate[@]}" </dev/null

# ── 8. From the outside ─────────────────────────────────────
# The server's own record of its address: it includes a port that an
# earlier deploy chose and this one did not repeat.
URL="$(as_root "sed -n 's/^PUBLIC_URL=//p' $REMOTE_ROOT/.env | tail -n 1" </dev/null)"
[ -n "$URL" ] || URL="https://$SITE"
CONSOLE_PORT="${URL##*:}"
[[ "$CONSOLE_PORT" =~ ^[0-9]+$ ]] || CONSOLE_PORT=443
CURL_TLS=()
[ "$TLS" = internal ] && CURL_TLS=(-k)
if [ "$TLS" = proxy ]; then
  step "Your web server forwards $DOMAIN to the console"
  cat <<EOF
The console listens on 127.0.0.1:$PROXY_PORT, unencrypted; your web server
keeps the certificate. If it is not set up yet, add:

  Caddy:
    $DOMAIN {
        reverse_proxy 127.0.0.1:$PROXY_PORT
    }

  nginx (in the server block for $DOMAIN, with its certificate):
    client_max_body_size 50m;
    location / {
        proxy_pass http://127.0.0.1:$PROXY_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
    }
EOF
fi
# Not ours to fail on: behind a proxy, whether the site answers yet depends
# on that proxy and the domain's DNS.
outside_failed() { if [ "$TLS" = proxy ]; then echo "warning: $*"; else die "$*"; fi; }
if [ -z "$LOCAL" ]; then
  step "Checking from outside the server"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "${CURL_TLS[@]}" "$URL/" || true)"
  case "$code" in
    200) echo "$URL answers";;
    000) outside_failed "$URL did not answer. Open TCP $([ "$CONSOLE_PORT" = 443 ] && echo "80 and 443" || echo "$CONSOLE_PORT") in the server's firewall (Lighthouse) or security group (CVM)${DOMAIN:+, and check the A record for $DOMAIN points at $HOST}.";;
    *) outside_failed "$URL answered HTTP $code; expected 200";;
  esac
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "${CURL_TLS[@]}" "$URL/rest/v1/" || true)"
  if [ "$code" = 401 ]; then echo "the database API asks for its key"
  else outside_failed "$URL/rest/v1/ answered HTTP $code without an API key; expected 401"
  fi
  # Nothing here publishes these; a firewall rule or another program might.
  for port in 3000 4000 5000 5432 8000 8100 9000 9999 ${PROXY_PORT:+$PROXY_PORT} ${STUDIO_PORT:+$STUDIO_PORT}; do
    if timeout 5 bash -c "</dev/tcp/$HOST/$port" 2>/dev/null; then
      die "port $port answers from the internet. This deploy does not publish it; find what does, and close it in the firewall / security group."
    fi
  done
  echo "the database, the engine and the internal services are closed to the internet"
fi

# Says where the password is, never what it is.
if [ -n "${FRS_ADMIN_PASSWORD:-}" ]; then
  where="the FRS_ADMIN_PASSWORD you gave"
elif [ -n "$LOCAL" ]; then
  where="the password from: sudo ayonix-frs login"
else
  where="the password from: ssh $DEST sudo ayonix-frs login"
fi
email="$(as_root "sed -n 1p $REMOTE_ROOT/admin-login" </dev/null)"
# The other addresses the console answers on (--also), as the server kept them.
also_on=""
for a in $(as_root "sed -n 's/^AYONIX_ALSO=//p' $REMOTE_ROOT/.env | tail -n 1" </dev/null | tr ',' ' '); do
  if [ "$CONSOLE_PORT" = 443 ]; then a="https://$a"; else a="https://$a:$CONSOLE_PORT"; fi
  also_on="${also_on:+$also_on, }$a"
done
cat <<EOF

Deployed $TAG to $DEST.

  Console:  $URL${also_on:+ (also $also_on)}
  Sign in:  $email, with $where
  Engine:   $FACE_ENGINE
EOF
[ "$TLS" = internal ] && echo "  (self-signed certificate: the browser warns once. Deploy with --domain for a trusted one.)"
[ "$FACE_ENGINE" = arcface ] && echo "  (ArcFace's models are licensed for research / non-commercial use only. To use the Ayonix engine once you have its package for this server: sudo ayonix-frs install-engine <package>, then sudo ayonix-frs use-engine ayonix. People enrolled meanwhile must be enrolled again.)"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Ayonix FRS deployed"
    echo
    echo "| | |"
    echo "|---|---|"
    echo "| Console | $URL |"
    echo "| Version | \`$TAG\` |"
    echo "| Sign in | \`$email\`, with $where |"
    if [ "$TLS" = internal ]; then
      echo "| Certificate | self-signed: the browser warns once. Deploy with a domain for a trusted one. |"
    fi
  } >> "$GITHUB_STEP_SUMMARY"
fi
