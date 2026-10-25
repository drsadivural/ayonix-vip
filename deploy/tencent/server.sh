#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS — the server side of deploy/tencent.
#
# deploy.sh copies this to /opt/ayonix-frs/bin/server.sh and runs it as root
# over SSH; it is also installed as `ayonix-frs` for whoever looks after the
# server:
#
#   sudo ayonix-frs status      what is running, and the engine's state
#   sudo ayonix-frs logs [svc]  follow the logs (ayonix-server, ayonix-ui, caddy)
#   sudo ayonix-frs login       the console's username and password
#   sudo ayonix-frs rollback    go back to the previous deploy
#
# The steps deploy.sh drives:
#   prepare                     Docker, the directory layout, the API key and
#                               the console login. Reads an optional password
#                               on stdin. Safe to run on every deploy.
#   engine-status               ok | missing | changed
#   install-engine <tarball>    unpack and verify the Ayonix FRS package
#   activate <tag> [--domain d --caddy-image i] [--recreate]
#                               load the shipped images and start them
#
# Layout (everything the deployment owns is under /opt/ayonix-frs):
#   compose.yml Caddyfile env.defaults bin/   shipped by deploy.sh
#   .env                                      AYONIX_API_KEY, the tag, the
#                                             domain; tuning lives here too
#   auth/htpasswd  console-login              the console's sign-in
#   models/ayonix_frs_1n/                     the engine package
#   images/                                   the shipped images (docker save)
#   incoming/                                 engine uploads in flight
# The gallery itself is the Docker volume ayonix-frs_ayonix-data.
# ──────────────────────────────────────────────────────────────
set -euo pipefail

ROOT=/opt/ayonix-frs
PROJECT=ayonix-frs
ENGINE="$ROOT/models/ayonix_frs_1n"

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root (sudo ayonix-frs ...)"

compose() { docker compose -p "$PROJECT" --project-directory "$ROOT" -f "$ROOT/compose.yml" "$@"; }

# Set KEY=VALUE in .env, replacing the line if it is there.
set_env() {
  local key="$1" value="$2" file="$ROOT/.env" tmp
  tmp="$(mktemp "$ROOT/.env.XXXXXX")"
  grep -v "^${key}=" "$file" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

get_env() { sed -n "s/^$1=//p" "$ROOT/.env" 2>/dev/null | tail -n1; }

# ── prepare ───────────────────────────────────────────────────
install_packages() {
  local missing=()
  command -v rsync >/dev/null || missing+=(rsync)
  command -v curl >/dev/null || missing+=(curl)
  command -v openssl >/dev/null || missing+=(openssl)
  if ! command -v docker >/dev/null; then
    # Ubuntu's own packages, from the apt mirror the image is already set up
    # with: on Tencent Cloud that is mirrors.tencentyun.com, inside the
    # region, which works from mainland China where download.docker.com and
    # Docker Hub may not.
    missing+=(docker.io docker-compose-v2)
  elif ! docker compose version >/dev/null 2>&1; then
    if dpkg -s docker-ce >/dev/null 2>&1; then missing+=(docker-compose-plugin); else missing+=(docker-compose-v2); fi
  fi
  if [ "${#missing[@]}" -gt 0 ]; then
    command -v apt-get >/dev/null || die "install ${missing[*]} first: this script only knows apt (Ubuntu / Debian)"
    say "installing ${missing[*]}"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -q
    apt-get install -y -q --no-install-recommends "${missing[@]}"
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  docker info >/dev/null 2>&1 || die "Docker is installed but not running: systemctl status docker"
}

write_login() {
  local user="$1" password="$2" hash
  # SHA-512 crypt: nginx checks it with the C library's crypt(), which musl
  # (the console image is Alpine) supports.
  hash="$(printf '%s' "$password" | openssl passwd -6 -stdin)"
  umask 077
  printf '%s:%s\n' "$user" "$password" > "$ROOT/console-login"
  printf '%s:%s\n' "$user" "$hash" > "$ROOT/auth/htpasswd.new"
  # nginx's workers (gid 101 in the image) read the file; nobody else needs
  # to. On the host that gid may name some system group: it only sees a hash.
  chgrp 101 "$ROOT/auth/htpasswd.new"
  chmod 640 "$ROOT/auth/htpasswd.new"
  mv "$ROOT/auth/htpasswd.new" "$ROOT/auth/htpasswd"
}

cmd_prepare() {
  local user="${1:-admin}" password=""
  case "$user" in *:*|"") die "the console username cannot be empty or contain ':'";; esac
  # A password on stdin replaces the current one; none keeps it, or makes one.
  if [ ! -t 0 ]; then IFS= read -r password || true; fi

  install_packages
  mkdir -p "$ROOT"/{bin,auth,models/arcface,images,incoming}
  chmod 700 "$ROOT/incoming"
  chmod 755 "$ROOT/auth"
  ln -sf "$ROOT/bin/server.sh" /usr/local/bin/ayonix-frs

  if [ ! -f "$ROOT/.env" ]; then
    install -m 600 "$ROOT/env.defaults" "$ROOT/.env"
    say "created $ROOT/.env (tuning goes there; deploys keep it)"
  fi
  if [ -z "$(get_env AYONIX_API_KEY)" ]; then
    # Shared by the server and the console's proxy; never leaves this machine.
    set_env AYONIX_API_KEY "$(openssl rand -base64 32 | tr -d '\n')"
    say "generated AYONIX_API_KEY"
  fi

  if [ -n "$password" ]; then
    write_login "$user" "$password"
  elif [ -f "$ROOT/console-login" ] && [ "$(cut -d: -f1 "$ROOT/console-login")" = "$user" ]; then
    write_login "$user" "$(cut -d: -f2- "$ROOT/console-login")"
  else
    write_login "$user" "$(openssl rand -base64 18 | tr -d '\n/+=' | cut -c1-20)"
    say "generated a console password: sudo ayonix-frs login"
  fi
}

# ── the engine package ───────────────────────────────────────
engine_fingerprint() { sha256sum "$ENGINE/SHA256SUMS" | cut -d' ' -f1; }

cmd_engine_status() {
  if [ ! -f "$ENGINE/SHA256SUMS" ]; then say missing
  elif [ "$(cat "$ENGINE/.verified" 2>/dev/null)" = "$(engine_fingerprint)" ]; then say ok
  else say changed
  fi
}

cmd_install_engine() {
  local tarball="$1" stage="$ROOT/models/.ayonix_frs_1n.new" old="$ROOT/models/.ayonix_frs_1n.old"
  [ -f "$tarball" ] || die "no such file: $tarball"
  rm -rf "$stage" "$old"
  mkdir -p "$stage"
  say "unpacking $(basename "$tarball")"
  tar -xzf "$tarball" -C "$stage" --no-same-owner
  [ -f "$stage/ayonix_frs_1n/SHA256SUMS" ] \
    || { rm -rf "$stage"; die "not the Ayonix FRS package: no ayonix_frs_1n/SHA256SUMS inside"; }
  say "verifying every file against SHA256SUMS"
  (cd "$stage/ayonix_frs_1n" && sha256sum -c --quiet SHA256SUMS) \
    || { rm -rf "$stage"; die "the package failed its own checksums; nothing was changed"; }
  [ -d "$ENGINE" ] && mv "$ENGINE" "$old"
  mv "$stage/ayonix_frs_1n" "$ENGINE"
  rm -rf "$stage" "$old"
  engine_fingerprint > "$ENGINE/.verified"
  rm -f "$tarball"
  say "engine installed: $(du -sh "$ENGINE" | cut -f1)"
}

# ── activate ─────────────────────────────────────────────────
health_json() { docker exec ayonix-server python3 -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8100/health', timeout=5).read().decode())" 2>/dev/null || true; }

wait_healthy() {
  local deadline=$((SECONDS + 420)) state
  say "waiting for the engine to load"
  while :; do
    state="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' ayonix-server 2>/dev/null || echo missing)"
    case "$state" in
      healthy) say "ayonix-server: healthy"; return 0;;
      unhealthy|exited|dead|missing) break;;
    esac
    [ "$SECONDS" -lt "$deadline" ] || break
    sleep 5
  done
  say "ayonix-server: $state"
  say "health: $(health_json)"
  docker logs --tail 40 ayonix-server 2>&1 | sed 's/^/  | /'
  return 1
}

# The console as a browser sees it: through TLS and the sign-in, to the API.
# With a domain this goes through Caddy and its real certificate, so it also
# proves the certificate was issued.
check_console() {
  local domain="$1" base="https://127.0.0.1" code body deadline=$((SECONDS + 180))
  local -a tls=(-k)
  [ -n "$domain" ] && { base="https://$domain"; tls=(--resolve "$domain:443:127.0.0.1"); }
  while :; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${tls[@]}" "$base/" || true)"
    [ "$code" = 401 ] && break
    if [ "$SECONDS" -ge "$deadline" ]; then
      say "the console answered HTTP ${code:-nothing} without a password; expected 401"
      [ -n "$domain" ] && { say "Caddy (no certificate? check the domain's A record points here):"; docker logs --tail 30 ayonix-caddy 2>&1 | sed 's/^/  | /'; }
      return 1
    fi
    sleep 5
  done
  say "console: asks for the sign-in"
  # The login goes in on stdin, not the command line, where ps would show it.
  body="$(sed 's/[\\"]/\\&/g; s/.*/user = "&"/' "$ROOT/console-login" \
    | curl -sf --max-time 10 -K - "${tls[@]}" "$base/api/health")" \
    || { say "the console refused its own login on /api/health"; return 1; }
  say "console: signed in, API reachable: $body"
}

load_images() {
  [ -f "$ROOT/images/manifest.json" ] || die "no images in $ROOT/images: run deploy.sh"
  say "loading images"
  tar -C "$ROOT/images" -cf - . | docker load | sed 's/^/  /'
}

prune_images() {
  local keep_a="$1" keep_b="$2" ref
  for ref in $(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep '^ayonix-frs/' || true); do
    case "${ref##*:}" in "$keep_a"|"$keep_b") ;; *) docker image rm "$ref" >/dev/null 2>&1 || true;; esac
  done
  docker image prune -f >/dev/null 2>&1 || true
}

cmd_activate() {
  local tag="$1" domain="" caddy_image="" recreate=""
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --domain) domain="$2"; shift 2;;
      --caddy-image) caddy_image="$2"; shift 2;;
      --recreate) recreate=1; shift;;
      *) die "activate: unknown option $1";;
    esac
  done
  [ "$(cmd_engine_status)" = ok ] || die "the Ayonix FRS engine is not installed: run deploy.sh with its package URL"

  load_images
  local previous
  previous="$(get_env AYONIX_TAG)"
  set_env AYONIX_TAG "$tag"
  set_env AYONIX_DOMAIN "$domain"
  set_env AYONIX_CADDY_IMAGE "$caddy_image"

  say "starting $tag${domain:+ for https://$domain}"
  if [ -n "$recreate" ]; then compose up -d --remove-orphans --force-recreate
  else compose up -d --remove-orphans
  fi

  if ! wait_healthy || ! check_console "$domain"; then
    [ -n "$previous" ] && [ "$previous" != "$tag" ] && say "the previous deploy ($previous) is still on disk: sudo ayonix-frs rollback"
    return 1
  fi
  [ "$previous" != "$tag" ] && set_env AYONIX_PREVIOUS_TAG "$previous"
  prune_images "$tag" "$(get_env AYONIX_PREVIOUS_TAG)"
  compose ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
}

cmd_rollback() {
  local current previous
  current="$(get_env AYONIX_TAG)"
  previous="$(get_env AYONIX_PREVIOUS_TAG)"
  [ -n "$previous" ] || die "no previous deploy to go back to"
  docker image inspect "ayonix-frs/server:$previous" >/dev/null 2>&1 || die "the images for $previous are no longer on this server"
  set_env AYONIX_TAG "$previous"
  set_env AYONIX_PREVIOUS_TAG "$current"
  say "rolling back $current -> $previous"
  compose up -d --remove-orphans
  wait_healthy && check_console "$(get_env AYONIX_DOMAIN)"
}

cmd_status() {
  say "deployed: $(get_env AYONIX_TAG)  previous: $(get_env AYONIX_PREVIOUS_TAG)"
  say "engine package: $(cmd_engine_status)"
  compose ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
  say "health: $(health_json)"
}

case "${1:-}" in
  prepare) shift; cmd_prepare "$@";;
  engine-status) cmd_engine_status;;
  install-engine) cmd_install_engine "${2:?install-engine <tarball>}";;
  activate) [ -n "${2:-}" ] || die "activate <tag>"; shift; cmd_activate "$@";;
  rollback) cmd_rollback;;
  status) cmd_status;;
  logs) shift; compose logs -f --tail 100 "$@";;
  login)
    [ -f "$ROOT/console-login" ] || die "no console login yet: run a deploy"
    say "user:     $(cut -d: -f1 "$ROOT/console-login")"
    say "password: $(cut -d: -f2- "$ROOT/console-login")";;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 64;;
esac
