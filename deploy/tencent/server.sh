#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS — the server side of deploy/tencent.
#
# deploy.sh copies this to /opt/ayonix-frs/bin/server.sh and runs it as root;
# it is also installed as `ayonix-frs` for whoever looks after the server:
#
#   sudo ayonix-frs status        what is running, the engine, the database
#   sudo ayonix-frs logs [svc]    follow the logs (web, db, auth, functions,
#                                 relay, ayonix-server, ...)
#   sudo ayonix-frs login         the administrator's email and password
#   sudo ayonix-frs backup        dump the database and the stored photos to
#                                 /opt/ayonix-frs/backups
#   sudo ayonix-frs restore <dir> --yes
#                                 put a backup's data back (same version)
#   sudo ayonix-frs export [--to FILE] [--passphrase-file FILE] [--unencrypted]
#                                 everything this server holds, in one
#                                 encrypted file for another server: the
#                                 database, the photos, the engine's data,
#                                 the keys and settings, the administrator
#   sudo ayonix-frs import FILE [--passphrase-file FILE] [--check] [--yes]
#                                 [--keep-settings]
#                                 take an export onto this freshly deployed
#                                 server (same version; any architecture).
#                                 See MIGRATE.md
#   sudo ayonix-frs rollback      go back to the previous deploy's images
#   sudo ayonix-frs test-isolation
#                                 sign up throwaway companies and try to cross
#                                 from one to another; removes them again
#   sudo ayonix-frs use-engine ayonix|arcface [--url URL | --local]
#                                 switch the face recogniser. ArcFace runs on
#                                 any server (its models are fetched and
#                                 verified for you); Ayonix needs its package
#                                 and an x86-64 server. People enrolled under
#                                 one engine are not matched by the other.
#                                 --url: use an engine that runs elsewhere,
#                                 such as the Windows side of a WSL install
#                                 (deploy/windows/engine.ps1); the engine
#                                 container then stops. --local brings it back.
#                                 AYONIX_HEALTH_WAIT=SECONDS sets how long it
#                                 waits for the engine (default 480).
#   sudo ayonix-frs install-arcface [--from buffalo_l.zip|FOLDER]
#                                 get the ArcFace models (downloaded, unless
#                                 given), checked against pinned SHA-256s
#
# The steps deploy.sh drives:
#   prepare [--admin-email E] [--company C]
#                                 Docker, the layout, and every secret in
#                                 .env. Reads an optional administrator
#                                 password on stdin. Safe on every deploy.
#   engine                        ayonix | arcface: what this server runs
#   engine-url                    the engine's address when it runs elsewhere
#   engine-status                 ok | missing | changed (the Ayonix package)
#   arcface-status                ok | missing | changed (the ArcFace models)
#   install-engine <tarball>      unpack and verify the Ayonix FRS package
#   pull                          fetch the Supabase images from their
#                                 registry; fails if the server cannot
#   activate <tag> --site S [--tls acme|internal|proxy] [--port N]
#            [--https-port N] [--http-port N] [--studio-port N]
#            [--also A[,B]] [--engine ayonix|arcface] [--skip-jwt a,b]
#            [--recreate]
#                                 --tls proxy: another web server on this
#                                 machine already has 80/443; the console
#                                 listens on 127.0.0.1:N (default 8780) for
#                                 it to forward the site to.
#                                 --https-port / --http-port: serve an IP
#                                 address on other ports than 443 / 80 when
#                                 something that cannot forward holds them
#                                 (IIS). Kept by later deploys until changed
#                                 --also: more addresses the console answers
#                                 on (another IP of this machine, such as its
#                                 Tailscale address), on the same port.
#                                 Devices and links keep --site. Kept by
#                                 later deploys; --also none removes them
#                                 load the shipped images, bring the database
#                                 up to date, start everything, make the
#                                 administrator, and check it all answers
#   migrate                       apply the database migrations not yet applied
#   admin [--force]               create the administrator, or reset its
#                                 password to the one in admin-login
#   reset-second-step <email>     for someone who lost the phone with their
#                                 sign-in codes, when no administrator can
#                                 reset it under Users
#
# Layout (everything the deployment owns is under /opt/ayonix-frs):
#   compose.yml supabase/ bin/       shipped by deploy.sh
#   functions/ migrations/           the edge functions and the database
#                                    schema, shipped by deploy.sh
#   relay/                           the live view relay, shipped by deploy.sh
#   installer/                       the device installer, shipped by deploy.sh
#   .env                             the secrets and settings; deploys keep it
#   admin-login                      the administrator's email and password
#   models/ayonix_frs_1n/            the Ayonix engine package
#   models/arcface/                  the ArcFace models
#   images/                          the shipped images (docker save)
#   incoming/ backups/
# The data lives in Docker volumes: ayonix-frs_db-data (the database),
# ayonix-frs_storage-data (enrollment photos), ayonix-frs_ayonix-data.
# ──────────────────────────────────────────────────────────────
set -euo pipefail

ROOT="${AYONIX_ROOT:-/opt/ayonix-frs}"
PROJECT=ayonix-frs
ENGINE="$ROOT/models/ayonix_frs_1n"
ARCFACE="$ROOT/models/arcface"
# How long use-engine waits for the engine to come up before it goes back to
# the one it had. The Ayonix engine takes about two minutes on a slow disk.
HEALTH_WAIT="${AYONIX_HEALTH_WAIT:-480}"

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

# These read files a fresh install does not have yet: nothing, then (set -e
# would stop the script at a failed read).
get_env() { { sed -n "s/^$1=//p" "$ROOT/.env" 2>/dev/null || true; } | tail -n1; }

# ── secrets ──────────────────────────────────────────────────
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# An HS256 JWT, as Supabase's own generate-keys.sh makes the API keys.
jwt() {
  local secret="$1" payload="$2" header body sig
  header="$(printf '%s' '{"alg":"HS256","typ":"JWT"}' | b64url)"
  body="$(printf '%s' "$payload" | b64url)"
  sig="$(printf '%s' "$header.$body" | openssl dgst -binary -sha256 -hmac "$secret" | b64url)"
  printf '%s.%s.%s' "$header" "$body" "$sig"
}

# Letters and digits only: these go into connection URLs and .env unquoted.
random_alnum() { openssl rand -base64 $(( $1 * 2 )) | tr -dc 'A-Za-z0-9' | cut -c1-"$1"; }

ensure_secret() {
  local key="$1"; shift
  [ -n "$(get_env "$key")" ] && return 0
  set_env "$key" "$("$@")"
  say "generated $key"
}

ensure_secrets() {
  ensure_secret POSTGRES_PASSWORD random_alnum 32
  ensure_secret SECRET_KEY_BASE random_alnum 64
  ensure_secret REALTIME_DB_ENC_KEY random_alnum 16
  ensure_secret PG_META_CRYPTO_KEY random_alnum 32
  ensure_secret AYONIX_API_KEY random_alnum 43
  # The API keys are signed with JWT_SECRET; a new secret means new keys.
  if [ -z "$(get_env JWT_SECRET)" ] || [ -z "$(get_env ANON_KEY)" ] || [ -z "$(get_env SERVICE_ROLE_KEY)" ]; then
    local secret iat exp
    secret="$(get_env JWT_SECRET)"
    [ -n "$secret" ] || secret="$(random_alnum 48)"
    iat="$(date +%s)"
    exp=$((iat + 10 * 365 * 24 * 3600))
    set_env JWT_SECRET "$secret"
    set_env ANON_KEY "$(jwt "$secret" "{\"role\":\"anon\",\"iss\":\"supabase\",\"iat\":$iat,\"exp\":$exp}")"
    set_env SERVICE_ROLE_KEY "$(jwt "$secret" "{\"role\":\"service_role\",\"iss\":\"supabase\",\"iat\":$iat,\"exp\":$exp}")"
    say "generated JWT_SECRET, ANON_KEY and SERVICE_ROLE_KEY"
  fi
}

# ── which machine this is, for the licence ──────────────────
# The engine reads the host's hardware from /sys (compose.yml); this adds the
# OS installation's ID. On Windows, deploy/windows/machine-id.ps1 writes which
# PC this is into the same folder at boot (the distro itself sees only the
# virtual machine WSL makes).
HOST_INFO=/var/lib/ayonix/host
host_identity() {
  mkdir -p "$HOST_INFO"
  chmod 755 "$HOST_INFO"
  if [ -s /etc/machine-id ]; then
    install -m 644 /etc/machine-id "$HOST_INFO/machine-id.new" && mv "$HOST_INFO/machine-id.new" "$HOST_INFO/machine-id"
  fi
}

# ── prepare ───────────────────────────────────────────────────
install_packages() {
  local missing=()
  command -v rsync >/dev/null || missing+=(rsync)
  command -v curl >/dev/null || missing+=(curl)
  command -v openssl >/dev/null || missing+=(openssl)
  command -v python3 >/dev/null || missing+=(python3)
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

admin_email() { sed -n 1p "$ROOT/admin-login" 2>/dev/null || true; }
admin_password() { sed -n 2p "$ROOT/admin-login" 2>/dev/null || true; }

write_admin_login() {
  ( umask 077; printf '%s\n%s\n' "$1" "$2" > "$ROOT/admin-login.new" )
  mv "$ROOT/admin-login.new" "$ROOT/admin-login"
}

cmd_prepare() {
  local email="" company="" password=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --admin-email) email="$(printf '%s' "${2:-}" | tr '[:upper:]' '[:lower:]')"; shift 2;;
      --company) company="${2:-}"; shift 2;;
      *) die "prepare: unknown option $1";;
    esac
  done
  # A password on stdin replaces the current one; none keeps it, or makes one.
  if [ ! -t 0 ]; then IFS= read -r password || true; fi
  [ -z "$email" ] || [[ "$email" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] \
    || die "the administrator's email does not look like one: $email"
  [ -z "$password" ] || [ "${#password}" -ge 8 ] || die "the administrator's password needs at least 8 characters"

  install_packages
  mkdir -p "$ROOT"/{bin,models/arcface,images,incoming,backups,functions,migrations,relay,installer}
  chmod 700 "$ROOT/incoming" "$ROOT/backups"
  host_identity
  ln -sf "$ROOT/bin/server.sh" /usr/local/bin/ayonix-frs

  if [ ! -f "$ROOT/.env" ]; then
    install -m 600 /dev/null "$ROOT/.env"
    say "created $ROOT/.env (settings go there; deploys keep it)"
  fi
  ensure_secrets
  [ -n "$company" ] && set_env AYONIX_COMPANY "$company"
  [ -n "$(get_env AYONIX_COMPANY)" ] || set_env AYONIX_COMPANY "Ayonix"

  [ -n "$email" ] || email="$(admin_email)"
  [ -n "$email" ] || email="admin@ayonix.local"
  if [ -n "$password" ]; then
    write_admin_login "$email" "$password"
  elif [ -n "$(admin_password)" ]; then
    write_admin_login "$email" "$(admin_password)"
  else
    write_admin_login "$email" "$(random_alnum 20)"
    say "generated the administrator's password: sudo ayonix-frs login"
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

# The engine's native code is built for one CPU architecture. A package for
# another one installs without complaint and then fails inside the container
# ("embed_server exited during init"), and running it through x86 emulation on
# ARM takes about 10 minutes for one image. So say so before anything changes.
host_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo x86-64;;
    aarch64|arm64) echo aarch64;;
    *) uname -m;;
  esac
}

# The architecture a package's binary is built for: the ELF header's
# e_machine field (2 bytes at offset 18) is 0x3e for x86-64, 0xb7 for aarch64.
elf_arch() {
  case "$(od -An -tx1 -j18 -N2 "$1" 2>/dev/null | tr -d ' \n')" in
    3e00) echo x86-64;;
    b700) echo aarch64;;
    *) echo unknown;;
  esac
}

# engine_arch_check DIR WHAT: stops unless DIR's engine can run on this host.
engine_arch_check() {
  local pkg host advice
  pkg="$(elf_arch "$1/bin/embed_server")"
  host="$(host_arch)"
  # Not a binary this knows: leave it to the engine's own start-up.
  if [ "$pkg" = unknown ] || [ "$pkg" = "$host" ]; then return 0; fi
  if [ "$pkg" = x86-64 ]; then
    advice="Use an x86-64 (Intel/AMD) server: on AWS not the Graviton types, which have a 'g' in the name (m6g, c7g, r6g), but m6i, c6i, c6a or similar"
  else
    advice="Use an ARM (aarch64) server: on AWS, the Graviton types (m6g, c7g, r6g)"
  fi
  die "$2 is built for $pkg, and this server is $host, so it can't run here (emulating it takes about 10 minutes per image). $advice. Or get a build of the package for $host from Ayonix. Nothing was changed."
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
  (engine_arch_check "$stage/ayonix_frs_1n" "the package ($(basename "$tarball"))") || { rm -rf "$stage"; exit 1; }
  [ -d "$ENGINE" ] && mv "$ENGINE" "$old"
  mv "$stage/ayonix_frs_1n" "$ENGINE"
  rm -rf "$stage" "$old"
  engine_fingerprint > "$ENGINE/.verified"
  rm -f "$tarball"
  say "engine installed: $(du -sh "$ENGINE" | cut -f1)"
}

# ── the ArcFace models ───────────────────────────────────────
# The other engine: InsightFace's det_10g (the face detector) and w600k_r50
# (the ArcFace recogniser), ONNX models that run on x86-64 and ARM alike.
# They are not in this repository. They come from the buffalo_l pack, the
# upstream project's own release; each file's SHA-256 is pinned below, so a
# download that changed or broke is refused instead of installed.
# Licence: research / non-commercial use only (the README says more).
ARCFACE_URL="https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip"
ARCFACE_REQUIRED="det_10g.onnx w600k_r50.onnx"
ARCFACE_OPTIONAL="2d106det.onnx"   # loaded when present; the pipeline does not need it

arcface_sha256() {
  case "$1" in
    det_10g.onnx) echo 5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91;;
    w600k_r50.onnx) echo 4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43;;
    2d106det.onnx) echo f001b856447c413801ef5c42091ed0cd516fcd21f2d6b79635b1e733a7109dbf;;
    *) return 1;;
  esac
}

# ok | missing | changed. A file that is there but is not the pinned one is
# `changed`, whatever else is missing.
cmd_arcface_status() {
  local f
  for f in $ARCFACE_REQUIRED $ARCFACE_OPTIONAL; do
    [ -f "$ARCFACE/$f" ] || continue
    [ "$(sha256sum "$ARCFACE/$f" | cut -d' ' -f1)" = "$(arcface_sha256 "$f")" ] || { say changed; return 0; }
  done
  for f in $ARCFACE_REQUIRED; do
    [ -f "$ARCFACE/$f" ] || { say missing; return 0; }
  done
  say ok
}

# Takes only the named files out of a zip, to fixed names in one folder: no
# path the archive gives is used, and nothing past a size limit is read.
UNZIP_PY='
import sys, zipfile
src, dest, wanted = sys.argv[1], sys.argv[2], sys.argv[3:]
LIMIT = 400 * 1024 * 1024
with zipfile.ZipFile(src) as z:
    members = {i.filename.rsplit("/", 1)[-1]: i for i in z.infolist() if not i.is_dir()}
    found = 0
    for name in wanted:
        info = members.get(name)
        if info is None:
            continue
        found += 1
        if info.file_size > LIMIT:
            sys.exit("%s is %d bytes: too big for a model" % (name, info.file_size))
        done = 0
        with z.open(info) as r, open(dest + "/" + name, "wb") as w:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                done += len(chunk)
                if done > LIMIT:
                    sys.exit("%s is bigger than the archive says: stopping" % name)
                w.write(chunk)
    if not found:
        sys.exit("none of " + ", ".join(wanted) + " is in the archive")
'

# install-arcface [--from buffalo_l.zip|FOLDER]: downloads the pack, or takes
# it from a file or folder (for a server that cannot reach GitHub), checks
# every file against its pin, and only then puts them in place.
cmd_install_arcface() {
  local from="" stage="$ROOT/models/.arcface.new" zip f want got
  while [ $# -gt 0 ]; do
    case "$1" in
      --from) from="${2:-}"; [ -n "$from" ] || die "install-arcface: --from needs a .zip file or a folder"; shift 2;;
      *) die "install-arcface: unknown option $1";;
    esac
  done
  command -v python3 >/dev/null || die "python3 is needed to unpack the models: apt-get install python3"
  rm -rf "$stage"
  mkdir -p "$stage"
  if [ -d "$from" ]; then
    for f in $ARCFACE_REQUIRED $ARCFACE_OPTIONAL; do
      if [ -f "$from/$f" ]; then cp "$from/$f" "$stage/$f"; fi
    done
  else
    zip="$from"
    if [ -z "$zip" ]; then
      zip="$stage/buffalo_l.zip"
      say "downloading the ArcFace models (about 290 MB) from $ARCFACE_URL"
      curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 20 --max-time 1800 -o "$zip" "$ARCFACE_URL" \
        || { rm -rf "$stage"; die "could not download $ARCFACE_URL. Download buffalo_l.zip on a machine that can, copy it here, and run: sudo ayonix-frs install-arcface --from <the file>. Nothing was changed."; }
    fi
    [ -f "$zip" ] || { rm -rf "$stage"; die "no such file: $zip"; }
    say "unpacking the models from $(basename "$zip")"
    # shellcheck disable=SC2086  # one argument per model
    python3 -I -c "$UNZIP_PY" "$zip" "$stage" $ARCFACE_REQUIRED $ARCFACE_OPTIONAL \
      || { rm -rf "$stage"; die "could not read the models from $zip: is it buffalo_l.zip? Nothing was changed."; }
    rm -f "$stage/buffalo_l.zip"
  fi
  say "verifying each model against its pinned SHA-256"
  for f in $ARCFACE_REQUIRED $ARCFACE_OPTIONAL; do
    if [ ! -f "$stage/$f" ]; then
      case " $ARCFACE_REQUIRED " in *" $f "*) rm -rf "$stage"; die "$f is not in ${from:-the download}. Nothing was changed.";; esac
      continue
    fi
    want="$(arcface_sha256 "$f")"
    got="$(sha256sum "$stage/$f" | cut -d' ' -f1)"
    [ "$got" = "$want" ] || { rm -rf "$stage"; die "$f is not the file this deploy expects (SHA-256 $got, expected $want). Nothing was changed."; }
  done
  # Replaced one by one, inside the folder the engine container already has
  # mounted, so a running engine sees them without being recreated.
  mkdir -p "$ARCFACE"
  for f in $ARCFACE_REQUIRED $ARCFACE_OPTIONAL; do
    [ -f "$stage/$f" ] || continue
    chmod 644 "$stage/$f"
    mv -f "$stage/$f" "$ARCFACE/$f"
  done
  rm -rf "$stage"
  # A pack uploaded by deploy.sh is ours to clear away; one given from elsewhere is not.
  case "$from" in "$ROOT"/incoming/*) [ ! -f "$from" ] || rm -f "$from";; esac
  say "ArcFace models installed: $(du -sh "$ARCFACE" | cut -f1) in $ARCFACE"
}

# The engine this server recognises with. A server deployed before there were
# two has none in .env, and ran the Ayonix one.
engine_name() { local e; e="$(get_env FACE_ENGINE)"; echo "${e:-ayonix}"; }

# Stops unless ENGINE's files are installed and can run on this server.
require_engine() {
  case "$1" in
    ayonix)
      [ "$(cmd_engine_status)" = ok ] \
        || die "the Ayonix FRS engine is not installed: run deploy.sh with its package URL, or use ArcFace for now: deploy.sh --engine arcface"
      engine_arch_check "$ENGINE" "the installed engine package";;
    arcface)
      [ "$(cmd_arcface_status)" = ok ] \
        || die "the ArcFace models are not installed: sudo ayonix-frs install-arcface (or deploy.sh --engine arcface)";;
    *) die "the engine is ayonix or arcface, not '$1'";;
  esac
}

# ── images ───────────────────────────────────────────────────
# The Supabase images, which the server pulls itself; ours are shipped.
# Read from compose.yml without its variables, which .env may not have yet.
registry_images() { sed -n 's/^ *image: *\([^ ]*\).*/\1/p' "$ROOT/compose.yml" | grep -v '^ayonix-frs/' | sort -u; }

cmd_pull() {
  local image failed=()
  for image in $(registry_images); do
    docker image inspect "$image" >/dev/null 2>&1 && continue
    say "pulling $image"
    docker pull -q "$image" >/dev/null 2>&1 || failed+=("$image")
  done
  [ "${#failed[@]}" -eq 0 ] || { say "could not pull: ${failed[*]}"; return 1; }
}

missing_images() {
  local image
  for image in "ayonix-frs/server:$1" "ayonix-frs/web:$1" $(registry_images); do
    docker image inspect "$image" >/dev/null 2>&1 || printf '%s ' "$image"
  done
}

# The images deploy.sh shipped. With --local they were built here, and
# there is nothing to load.
load_images() {
  local tag="$1" missing
  missing="$(missing_images "$tag")"
  [ -n "$missing" ] || return 0
  [ -f "$ROOT/images/manifest.json" ] || die "missing images: $missing(run deploy.sh)"
  say "loading images"
  tar -C "$ROOT/images" -cf - . | docker load | sed 's/^/  /'
  missing="$(missing_images "$tag")"
  [ -z "$missing" ] || die "still missing after loading what deploy.sh sent: $missing"
}

prune_images() {
  local keep_a="$1" keep_b="$2" ref
  for ref in $(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep '^ayonix-frs/' || true); do
    case "${ref##*:}" in "$keep_a"|"$keep_b") ;; *) docker image rm "$ref" >/dev/null 2>&1 || true;; esac
  done
}

# ── health ───────────────────────────────────────────────────
container_state() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null || echo missing; }

# wait_healthy SECONDS CONTAINER...
wait_healthy() {
  local deadline=$((SECONDS + $1)) c state
  local -a pending
  shift
  while :; do
    pending=()
    for c in "$@"; do
      state="$(container_state "$c")"
      case "$state" in
        healthy|running) ;;
        *) pending+=("$c:$state");;
      esac
    done
    [ "${#pending[@]}" -eq 0 ] && return 0
    [ "$SECONDS" -lt "$deadline" ] || break
    sleep 3
  done
  say "not healthy: ${pending[*]}"
  for c in "${pending[@]}"; do
    c="${c%%:*}"
    say "$c, last lines:"
    docker logs --tail 30 "$c" 2>&1 | sed 's/^/  | /'
  done
  return 1
}

# ── where the engine runs ────────────────────────────────────
# In the ayonix-server container, or elsewhere: on the Windows side of a WSL
# install, say (deploy/windows/engine.ps1). Then the functions reach it at
# AYONIX_ENGINE_URL and the container does not run (AYONIX_ENGINE_REPLICAS=0).
engine_url() { get_env AYONIX_ENGINE_URL; }
engine_is_external() { [ -n "$(engine_url)" ]; }

health_json() {
  if engine_is_external; then
    curl -s --noproxy '*' --max-time 5 "$(engine_url)/health" 2>/dev/null || true
  else
    docker exec ayonix-server python3 -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8100/health', timeout=5).read().decode())" 2>/dev/null || true
  fi
}

# wait_engine SECONDS: an engine elsewhere answers and is ready. (The
# container's own healthcheck covers the one here.)
wait_engine() {
  local deadline=$((SECONDS + $1)) h
  engine_is_external || return 0
  while :; do
    h="$(health_json)"
    case "$h" in
      *'"state":"ready"'*) return 0;;
      # ArcFace has nothing to start: "disabled" there means the Ayonix part.
      *'"engine":"arcface"'*'"status":"ok"'*|*'"status":"ok"'*'"engine":"arcface"'*) return 0;;
    esac
    if [ "$SECONDS" -ge "$deadline" ]; then
      say "the engine at $(engine_url) is not ready: ${h:-no answer}"
      return 1
    fi
    sleep 3
  done
}

# The containers to wait for, the engine's among them when it runs here.
wait_stack() {
  local seconds="$1"
  shift
  if engine_is_external; then wait_healthy "$seconds" "$@" && wait_engine "$seconds"
  else wait_healthy "$seconds" ayonix-server "$@"
  fi
}

# python3 on the compose network, for scripts that reach the services by name:
# in the engine container, or in a throwaway one from its image when the
# engine runs elsewhere.
compose_python() {
  if [ "$(docker inspect -f '{{.State.Running}}' ayonix-server 2>/dev/null)" = true ]; then
    docker exec -i ayonix-server python3 "$@"
  else
    docker run --rm -i --network ayonix-frs_default --entrypoint python3 "ayonix-frs/server:$(get_env AYONIX_TAG)" "$@"
  fi
}

# The engine container's /data (its own small database), as a .tar.gz on
# stdout, whether or not the container runs.
engine_data_tar() {
  if [ "$(docker inspect -f '{{.State.Running}}' ayonix-server 2>/dev/null)" = true ]; then
    docker exec ayonix-server tar -C /data -czf - .
  else
    docker run --rm -v ayonix-frs_ayonix-data:/data:ro --entrypoint tar "ayonix-frs/web:$(get_env AYONIX_TAG)" -C /data -czf - .
  fi
}
engine_data_kb() {
  if [ "$(docker inspect -f '{{.State.Running}}' ayonix-server 2>/dev/null)" = true ]; then
    docker exec ayonix-server du -sk /data | cut -f1
  else
    docker run --rm -v ayonix-frs_ayonix-data:/data:ro --entrypoint du "ayonix-frs/web:$(get_env AYONIX_TAG)" -sk /data | cut -f1
  fi
}

# ── the database ─────────────────────────────────────────────
psql_db() { docker exec -i ayonix-db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }

# Each migration runs in one transaction with its own record, so a failure
# leaves the database as the last good migration left it. The record table is
# the one the Supabase CLI keeps, so `supabase migration list` reads it too.
cmd_migrate() {
  local file name version applied=0 shared
  # Migrations are recorded by version: a second file with a version already
  # run would never run.
  shared="$(find "$ROOT/migrations" -maxdepth 1 -name '*.sql' -printf '%f\n' 2>/dev/null | sed 's/_.*//' | sort | uniq -d | head -n1)"
  [ -z "$shared" ] || die "two migrations share the version $shared: each needs its own timestamp"
  psql_db -c "set client_min_messages = warning; create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);" >/dev/null
  for file in "$ROOT"/migrations/*.sql; do
    [ -e "$file" ] || continue
    name="$(basename "$file" .sql)"
    version="${name%%_*}"
    [[ "$version" =~ ^[0-9]+$ ]] || die "migrations/$name.sql: the name must start with its timestamp"
    [ -n "$(psql_db -tAc "select 1 from supabase_migrations.schema_migrations where version = '$version'")" ] && continue
    if ! { echo "begin;"; cat "$file"; printf '\n;\ninsert into supabase_migrations.schema_migrations (version, name) values (%s, %s);\ncommit;\n' \
             "'$version'" "'${name//\'/\'\'}'"; } | psql_db >/dev/null; then
      die "migration $name failed; the database is as the migration before it left it"
    fi
    say "  applied $name"
    applied=$((applied + 1))
  done
  # Alert rules queue their messages in the database, which wakes the
  # function that sends them (notify-dispatch) at this address.
  if [ -n "$(psql_db -tAc "select 1 from pg_proc where proname = 'notify_dispatch_configure'")" ]; then
    psql_db -c "select public.notify_dispatch_configure('http://functions:9000/notify-dispatch')" >/dev/null
  fi
  # The database API reads the schema once; tell it the schema changed.
  psql_db -c "notify pgrst, 'reload schema'" >/dev/null
  say "database: $applied migration(s) applied, $(psql_db -tAc 'select count(*) from supabase_migrations.schema_migrations') in all"
}

# ── the administrator ────────────────────────────────────────
# Through the sign-in service's admin API, from inside the engine container,
# which has Python and sits on the compose network. Creates the account
# (confirmed, with its own organisation) or resets its password.
ADMIN_PY='
import json, sys, urllib.request, urllib.error
cfg = json.load(sys.stdin)
headers = {"Authorization": "Bearer " + cfg["key"], "apikey": cfg["key"], "Content-Type": "application/json"}
def call(method, path, body=None):
    req = urllib.request.Request("http://auth:9999" + path, method=method, headers=headers,
                                 data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")
uid, page = None, 1
while uid is None:
    status, body = call("GET", "/admin/users?page=%d&per_page=200" % page)
    if status != 200:
        sys.exit("listing users: HTTP %s %s" % (status, body))
    users = body.get("users") or []
    uid = next((u["id"] for u in users if (u.get("email") or "").lower() == cfg["email"]), None)
    if len(users) < 200:
        break
    page += 1
if uid:
    status, body = call("PUT", "/admin/users/" + uid, {"password": cfg["password"], "email_confirm": True})
else:
    status, body = call("POST", "/admin/users", {"email": cfg["email"], "password": cfg["password"], "email_confirm": True,
        "user_metadata": {"full_name": "Administrator", "company_name": cfg["company"]}})
if status not in (200, 201):
    sys.exit("saving the administrator: HTTP %s %s" % (status, body.get("msg") or body))
print(body["id"])
'

json_string() { printf '%s' "$1" | sed 's/[\\"]/\\&/g; s/.*/"&"/'; }

cmd_admin() {
  local email password marker uid
  email="$(admin_email)"; password="$(admin_password)"
  if [ -z "$email" ] || [ -z "$password" ]; then die "no administrator yet: run sudo ayonix-frs prepare"; fi
  marker="$(printf '%s\n%s\n' "$email" "$password" | sha256sum | cut -d' ' -f1)"
  if [ "${1:-}" != --force ] && [ "$(cat "$ROOT/.admin-applied" 2>/dev/null)" = "$marker" ]; then
    say "administrator: $email (unchanged)"
    return 0
  fi
  uid="$(printf '{"email":%s,"password":%s,"key":%s,"company":%s}' "$(json_string "$email")" "$(json_string "$password")" \
           "$(json_string "$(get_env SERVICE_ROLE_KEY)")" "$(json_string "$(get_env AYONIX_COMPANY)")" \
         | compose_python -c "$ADMIN_PY")" || die "could not save the administrator"
  [[ "$uid" =~ ^[0-9a-f-]{36}$ ]] || die "the sign-in service returned no user id"
  # Platform administrator: every organisation, no licence needed.
  psql_db -c "update public.profiles set is_platform_admin = true where id = '$uid'" >/dev/null
  printf '%s\n' "$marker" > "$ROOT/.admin-applied"
  say "administrator: $email"
}

# For someone who lost the phone with their codes when no administrator can
# reset it in the console (Users). They sign in with their password, and set up
# a new one if their company requires it. The audit trail records it.
cmd_reset_second_step() {
  local email="${1:-}" n
  [ -n "$email" ] || die "reset-second-step <email>"
  n="$(psql_db -tA -v "email=$email" <<'SQL'
with gone as (delete from auth.mfa_factors f using auth.users u
               where u.id = f.user_id and lower(u.email) = lower(:'email') returning 1)
select case when not exists (select 1 from auth.users where lower(email) = lower(:'email')) then 'none' else (select count(*)::text from gone) end;
SQL
)" || die "could not reset it"
  case "$n" in
    none) die "nobody signs in as $email";;
    0) say "$email has no second step";;
    *) say "$email: the second step is reset; the next sign-in asks for the password only, or for a new authenticator where the company requires one";;
  esac
}

# ── checks ───────────────────────────────────────────────────
# An 8x8 white JPEG: no face in it, but the engine has to look to say so.
BLANK_JPEG='/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AB//Z'

# The console as a browser reaches it: TLS on 443, the page, the API key
# check, a real sign-in as the administrator, and the engine through the
# recognition function. With a domain this uses its real certificate, so it
# also proves the certificate was issued.
check_console() {
  local site tls url port anon code body token deadline=$((SECONDS + 180))
  local -a curl_tls
  site="$(get_env AYONIX_SITE)"; tls="$(get_env AYONIX_TLS)"; anon="$(get_env ANON_KEY)"
  if [ "$tls" = proxy ]; then
    # Behind another web server: the console as that server reaches it.
    url="http://$site"
    curl_tls=(--noproxy "*" --connect-to "$site:80:127.0.0.1:$(get_env AYONIX_HTTP_PORT)")
  else
    url="$(get_env PUBLIC_URL)"
    [ -n "$url" ] || url="https://$site"
    port="$(get_env AYONIX_HTTPS_PORT)"
    [ -n "$port" ] || port=443
    # To this machine, whatever the address resolves to from here (for an
    # IP, the public one may not loop back), still asking for the site by name.
    curl_tls=(--noproxy "*" --connect-to "$site:$port:127.0.0.1:$port")
    [ "$tls" = internal ] && curl_tls+=(-k)
  fi
  while :; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${curl_tls[@]}" "$url/" || true)"
    [ "$code" = 200 ] && break
    if [ "$SECONDS" -ge "$deadline" ]; then
      say "the console answered HTTP ${code:-nothing} on $url; expected 200"
      [ "$tls" = acme ] && say "no certificate yet? The A record for $site must point at this server, and ports 80 and 443 be open to the internet."
      docker logs --tail 30 ayonix-web 2>&1 | sed 's/^/  | /'
      return 1
    fi
    sleep 5
  done
  say "console: $url"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "${curl_tls[@]}" "$url/rest/v1/" || true)"
  [ "$code" = 401 ] || { say "the database API answered HTTP $code without an API key; expected 401"; return 1; }
  # The password goes in on stdin, not the command line, where ps would show it.
  token="$(printf '{"email":%s,"password":%s}' "$(json_string "$(admin_email)")" "$(json_string "$(admin_password)")" \
    | curl -sf --max-time 15 "${curl_tls[@]}" -H "apikey: $anon" -H 'Content-Type: application/json' --data-binary @- \
        "$url/auth/v1/token?grant_type=password" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')" || true
  [ -n "$token" ] || { say "the administrator could not sign in"; docker logs --tail 20 ayonix-auth 2>&1 | sed 's/^/  | /'; return 1; }
  say "sign-in: the administrator signed in"
  body="$(printf '{"image":"data:image/jpeg;base64,%s"}' "$BLANK_JPEG" \
    | curl -s --max-time 60 "${curl_tls[@]}" -H "apikey: $anon" -H "Authorization: Bearer $token" \
        -H 'Content-Type: application/json' --data-binary @- "$url/functions/v1/verification-api/extract-embedding" || true)"
  case "$body" in
    *'"model_version"'*) say "recognition: the functions reach the engine ($(printf '%s' "$body" | sed -n 's/.*"model_version":"\([^"]*\)".*/\1/p'))";;
    # Up, but the company has no valid licence yet: no face is detected or
    # recognised until an administrator activates one (License page).
    *'"licence"'*) say "recognition: waiting for a licence: activate one under License; until then no face is detected or recognised";;
    # The administrator has an authenticator, and this check has no code to give.
    # The function answered; the engine itself is checked by its health.
    *'"mfa_required"'*) say "recognition: not tried as the administrator, whose account asks for a code; the engine answers: $(health_json)";;
    *)
      say "recognition: the functions could not use the engine: $(printf '%s' "$body" | head -c 300)"
      docker logs --tail 30 ayonix-functions 2>&1 | sed 's/^/  | /'
      return 1;;
  esac
}

# ── switching engines ────────────────────────────────────────
# People enrolled under one engine hold templates the other cannot compare
# (ArcFace: 512 numbers, Ayonix: 1536), so after a switch they are not matched
# until they are enrolled again. Their photos stay.
people_on_other_engine() {
  local dim=512
  [ "$1" = ayonix ] && dim=1536
  psql_db -tAc "select count(distinct person_id) from public.face_embeddings where coalesce(array_length(embedding, 1), 0) <> $dim" 2>/dev/null </dev/null || echo "?"
}

# use-engine ayonix|arcface [--url URL | --local]: restarts the engine on the
# other recogniser, and checks the console can still extract a face template
# with it. If it can't, the settings go back to what they were.
# --url: the engine runs elsewhere (the Windows side of a WSL install:
# deploy/windows/engine.ps1) and the functions use it there; the engine
# container stops. --local: back to the container. Neither: where it is now.
cmd_use_engine() {
  local want="${1:-}" url="" here="" current current_url was other h
  shift || true
  while [ $# -gt 0 ]; do
    case "$1" in
      --url) url="${2:-}"; shift 2;;
      --local) here=1; shift;;
      *) die "use-engine: unknown option $1";;
    esac
  done
  case "$want" in ayonix|arcface) ;; *) die "use-engine ayonix|arcface [--url URL | --local]";; esac
  [ -z "$url" ] || [ -z "$here" ] || die "use-engine: --url or --local, not both"
  [ -n "$(get_env AYONIX_TAG)" ] || die "nothing is deployed yet: run deploy.sh first"
  current="$(engine_name)"
  current_url="$(engine_url)"
  [ -n "$url$here" ] || url="$current_url"

  if [ -n "$url" ] && [ -z "$here" ]; then
    url="${url%/}"
    [[ "$url" =~ ^https?://[^/[:space:]]+$ ]] || die "--url wants the engine's address, like http://192.168.3.10:8100"
    # The functions call it from their container; this checks from here.
    h="$(curl -s --noproxy '*' --max-time 10 "$url/health" || true)"
    [[ "$h" == *"\"engine\":\"$want\""* ]] || die "the engine at $url does not answer as $want (its /health: ${h:-no answer})"
    if [ "$want" = "$current" ] && [ "$url" = "$current_url" ] && wait_engine 5 >/dev/null; then
      say "already recognising with $want at $url"
      return 0
    fi
    set_env FACE_ENGINE "$want"
    set_env AYONIX_ENGINE_URL "$url"
    set_env AYONIX_ENGINE_REPLICAS 0
    say "recognising with $want at $url; the engine container stops"
    compose up -d --remove-orphans >/dev/null
    if ! { wait_engine "$HEALTH_WAIT" && wait_healthy 120 ayonix-functions && check_console; }; then
      say "$want at $url did not work: the settings go back to $current${current_url:+ at $current_url}"
      set_env FACE_ENGINE "$current"
      set_env AYONIX_ENGINE_URL "$current_url"
      set_env AYONIX_ENGINE_REPLICAS "$([ -n "$current_url" ] && echo 0)"
      compose up -d --remove-orphans >/dev/null
      return 1
    fi
  else
    was="$(container_state ayonix-server)"
    if [ "$want" = "$current" ] && [ -z "$current_url" ] && [ "$was" = healthy ]; then
      say "already recognising with $want"
      return 0
    fi
    if [ "$want" = arcface ] && [ "$(cmd_arcface_status)" != ok ]; then cmd_install_arcface; fi
    require_engine "$want"
    set_env FACE_ENGINE "$want"
    say "restarting the engine with $want"
    if [ -n "$current_url" ]; then
      # Back from an engine elsewhere: the container runs again, and the
      # functions follow it.
      set_env AYONIX_ENGINE_URL ""
      set_env AYONIX_ENGINE_REPLICAS ""
      compose up -d --remove-orphans >/dev/null
    fi
    compose up -d --no-deps --force-recreate ayonix-server >/dev/null
    if ! { wait_healthy "$HEALTH_WAIT" ayonix-server && check_console; }; then
      say "$want did not come up: the settings go back to $current${current_url:+ at $current_url}"
      set_env FACE_ENGINE "$current"
      set_env AYONIX_ENGINE_URL "$current_url"
      set_env AYONIX_ENGINE_REPLICAS "$([ -n "$current_url" ] && echo 0)"
      compose up -d --remove-orphans >/dev/null
      [ -n "$current_url" ] || compose up -d --no-deps --force-recreate ayonix-server >/dev/null
      # Only worth waiting for if it was working before.
      if [ "$was" = healthy ]; then wait_healthy "$HEALTH_WAIT" ayonix-server >/dev/null || true; fi
      return 1
    fi
  fi
  say "recognising with $want${url:+ at $url}"
  other="$(people_on_other_engine "$want")"
  if [[ "$other" =~ ^[0-9]+$ ]] && [ "$other" -gt 0 ]; then
    say "$other people were enrolled with the other engine. This one can't read their templates, so they are not matched until they are enrolled again; their photos are kept."
  fi
  if [ "$want" = arcface ]; then say "The ArcFace models are licensed for research / non-commercial use only."; fi
}

# ── activate ─────────────────────────────────────────────────
valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }

# --also's addresses, checked and tidied: an IPv4 address or a host name each,
# separated by commas or spaces, in lower case, each once and none the site.
# Prints them comma-separated; fails on anything else (a port, a scheme, IPv6).
also_list() {
  local site="$1" list="$2" a out=""
  # Only these characters: nothing the shell would expand when it splits them.
  [[ "$list" =~ ^[A-Za-z0-9.,\ -]*$ ]] || return 1
  for a in ${list//,/ }; do
    a="$(printf '%s' "$a" | tr '[:upper:]' '[:lower:]')"
    if [[ "$a" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]]; then
      local n
      for n in "${BASH_REMATCH[@]:1}"; do [ "$n" -le 255 ] || return 1; done
    elif [[ "$a" =~ ^[0-9.]+$ ]] || ! [[ "$a" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]]; then
      # Numbers and dots that are not an IPv4 address ("1.2.3") are no name either.
      return 1
    fi
    [ "$a" = "$site" ] && continue
    case ",$out," in *",$a,"*) continue;; esac
    out="${out:+$out,}$a"
  done
  printf '%s' "$out"
}

# What Caddy's site block answers for (AYONIX_LISTEN): the site and the --also
# addresses, each with the port when it is not 443 ("a:9443, b:9443").
listen_on() {
  local site="$1" port="$2" also="$3" a out
  out="$site${port:+:$port}"
  for a in ${also//,/ }; do out="$out, $a${port:+:$port}"; done
  printf '%s' "$out"
}

# The devices' built-in face engine (ArcFace, gateway/service/edge/arcface.py)
# where its two model files are installed here (install-arcface): Caddy serves
# them to devices at /edge/models/arcface/, each with its SHA-256 beside it;
# ayonix-device-templates keeps an ArcFace template of every enrolment photo;
# and gateway-api offers it to devices (AYONIX_DEVICE_ENGINE). Without the
# files, devices do face detection only, or use an engine set on them.
device_engine_setup() {
  local dir="$ROOT/models/arcface" f have=1
  for f in det_10g.onnx w600k_r50.onnx; do [ -s "$dir/$f" ] || have=""; done
  if [ -n "$have" ]; then
    for f in det_10g.onnx w600k_r50.onnx; do
      if [ ! -s "$dir/$f.sha256" ] || [ "$dir/$f" -nt "$dir/$f.sha256" ]; then
        sha256sum "$dir/$f" | cut -d' ' -f1 > "$dir/$f.sha256"
        chmod 0644 "$dir/$f.sha256"
      fi
    done
    set_env AYONIX_DEVICE_ENGINE arcface-v1.0
    set_env AYONIX_DEVICE_TEMPLATES_REPLICAS 1
  else
    set_env AYONIX_DEVICE_ENGINE ""
    set_env AYONIX_DEVICE_TEMPLATES_REPLICAS 0
  fi
}

cmd_activate() {
  local tag="$1" site="" tls="" port="" https_port="" http_port="" studio_port="" engine="" skip_jwt="" recreate=""
  local also="" also_given="" previous previous_tls public_url
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --site) site="$2"; shift 2;;
      --tls) tls="$2"; shift 2;;
      --port) port="$2"; shift 2;;
      --https-port) https_port="$2"; shift 2;;
      --http-port) http_port="$2"; shift 2;;
      --studio-port) studio_port="$2"; shift 2;;
      --also) also="$2"; also_given=1; shift 2;;
      --engine) engine="$2"; shift 2;;
      --skip-jwt) skip_jwt="$2"; shift 2;;
      --recreate) recreate=1; shift;;
      *) die "activate: unknown option $1";;
    esac
  done
  [ -n "$engine" ] || engine="$(engine_name)"
  [ -n "$site" ] || site="$(get_env AYONIX_SITE)"
  [ -n "$site" ] || die "activate: --site (the domain or the server's IP) is needed the first time"
  previous_tls="$(get_env AYONIX_TLS)"
  [ -n "$tls" ] || tls="$previous_tls"
  [ -n "$tls" ] || tls=acme
  case "$tls" in acme|internal|proxy) ;; *) die "--tls is acme, internal or proxy";; esac
  if [ "$tls" = proxy ]; then
    [ -z "$https_port$http_port" ] \
      || die "--https-port and --http-port serve the console directly; behind another web server (--tls proxy) it has neither"
    if [ -z "$port" ] && [ "$previous_tls" = proxy ]; then port="$(get_env AYONIX_HTTP_PORT)"; fi
    [ -n "$port" ] || port=8780
    if ! [[ "$port" =~ ^[0-9]+$ ]] || [ "$port" -lt 1024 ] || [ "$port" -gt 65534 ]; then die "--port wants a free port number from 1024 up"; fi
  else
    # Ports chosen once stay chosen: a later deploy need not repeat them.
    if [ "$previous_tls" != proxy ]; then
      [ -n "$https_port" ] || https_port="$(get_env AYONIX_HTTPS_PORT)"
      [ -n "$http_port" ] || http_port="$(get_env AYONIX_HTTP_PORT)"
    fi
    [ -n "$https_port" ] || https_port=443
    [ -n "$http_port" ] || http_port=80
    valid_port "$https_port" || die "--https-port wants a port number, not '$https_port'"
    valid_port "$http_port" || die "--http-port wants a port number, not '$http_port'"
    [ "$https_port" != "$http_port" ] || die "HTTPS and HTTP cannot share port $https_port"
    if [ "$tls" = acme ] && { [ "$https_port" != 443 ] || [ "$http_port" != 80 ]; }; then
      die "a domain's certificate needs ports 80 and 443, and this server is set to $https_port and $http_port (--https-port 443 --http-port 80 moves it back). On other ports, serve the IP address (--tls internal), or put the domain behind the web server that has them (--tls proxy)"
    fi
  fi
  [ -z "$studio_port" ] || valid_port "$studio_port" || die "--studio-port wants a port number, not '$studio_port'"
  # More addresses for the console: kept by later deploys until given again.
  if [ -n "$also_given" ]; then
    [ "$also" = none ] && also=""
  else
    also="$(get_env AYONIX_ALSO)"
  fi
  also="$(also_list "$site" "$also")" \
    || die "--also wants IPv4 addresses or host names, comma-separated, without a scheme or port (or none), not '$also'"
  if [ "$tls" = proxy ] && [ -n "$also" ]; then
    die "--also: behind another web server (--tls proxy), that server answers for its addresses; drop --also (--also none)"
  fi
  # An engine elsewhere has its own files; one here needs them here.
  engine_is_external || require_engine "$engine"

  load_images "$tag"
  previous="$(get_env AYONIX_TAG)"
  set_env AYONIX_TAG "$tag"
  set_env AYONIX_SITE "$site"
  set_env AYONIX_TLS "$tls"
  set_env FACE_ENGINE "$engine"
  public_url="https://$site"
  if [ "$tls" = proxy ]; then
    set_env AYONIX_LISTEN ":80"
    set_env AYONIX_BIND 127.0.0.1
    set_env AYONIX_HTTP_PORT "$port"
    set_env AYONIX_HTTPS_PORT "$((port + 1))"
    set_env AYONIX_TRUSTED_PROXIES private_ranges
  else
    if [ "$https_port" = 443 ]; then
      if [ -n "$also" ]; then set_env AYONIX_LISTEN "$(listen_on "$site" "" "$also")"; else set_env AYONIX_LISTEN ""; fi
      set_env AYONIX_HTTPS_PORT ""
    else
      # Caddy listens for the site on that port (so its redirect from plain
      # HTTP names it), and Docker publishes the same port.
      public_url="https://$site:$https_port"
      set_env AYONIX_LISTEN "$(listen_on "$site" "$https_port" "$also")"
      set_env AYONIX_HTTPS_PORT "$https_port"
    fi
    if [ "$http_port" = 80 ]; then set_env AYONIX_HTTP_PORT ""; else set_env AYONIX_HTTP_PORT "$http_port"; fi
    set_env AYONIX_BIND ""
    set_env AYONIX_TRUSTED_PROXIES ""
  fi
  set_env PUBLIC_URL "$public_url"
  # Devices, links and the certificate a browser is first given stay on the
  # site; the console also answers on these.
  set_env AYONIX_ALSO "$also"
  if [ -n "$studio_port" ]; then
    if [ "$studio_port" = 3000 ]; then set_env AYONIX_STUDIO_PORT ""; else set_env AYONIX_STUDIO_PORT "$studio_port"; fi
  fi
  [ -n "$skip_jwt" ] && set_env FUNCTIONS_SKIP_JWT "$skip_jwt"
  device_engine_setup
  host_identity
  local -a up=(up -d --remove-orphans)
  [ -n "$recreate" ] && up+=(--force-recreate)

  say "starting the database"
  compose "${up[@]}" db auth rest storage
  wait_healthy 180 ayonix-db ayonix-auth ayonix-rest ayonix-storage || return 1
  # The sign-in and storage services create their own tables on first start;
  # the migrations refer to them, so they run after.
  cmd_migrate

  say "starting $tag on $public_url"
  compose "${up[@]}"
  # The functions, the relay and the installer are files on disk, read when
  # they start.
  [ -n "$recreate" ] || compose restart functions relay installer >/dev/null
  say "waiting for the engine to load"
  if ! wait_stack 480 ayonix-functions ayonix-web ayonix-realtime ayonix-relay \
       || ! cmd_admin || ! check_console; then
    say "engine: $(health_json)"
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
  say "rolling back $current -> $previous (the images; the database keeps its schema, and the functions their current code)"
  compose up -d --remove-orphans
  wait_stack 480 ayonix-functions ayonix-web && check_console
}

# ── backup, restore, and moving to another server ────────────
migration_versions() { psql_db -tAc "select version from supabase_migrations.schema_migrations order by version"; }

# The tables whose data a backup puts back: everything in public (people,
# photos' records, templates, logs, cameras, settings), auth (sign-ins) and
# storage (the photos' records), except the tables in which the sign-in and
# storage services record their own migrations. The new server's services
# made those themselves.
RESTORED_SCHEMAS='public|auth|storage'
NOT_RESTORED=' (auth schema_migrations|storage migrations) '

# Rows per table in a database dump, read from the dump itself:
# "schema.table rows", one per line, for the tables a restore puts back. In
# COPY's text format a row is one line (a newline in a value is written \n).
dump_row_counts() {
  docker exec -i ayonix-db pg_restore -f - --data-only < "$1" \
    | awk '/^COPY /{t=$2; n=0; inside=1; next} inside && /^\\\.$/{print t, n; inside=0; next} inside{n++}' \
    | grep -E "^($RESTORED_SCHEMAS)\." | grep -vE "^(auth\.schema_migrations|storage\.migrations) " | sort
}

# The whole database in one consistent snapshot, then the files it points at:
# the stored photos and the engine's own data. In that order, so a photo
# added meanwhile is at worst an extra file, never a missing one.
dump_data() {
  local dir="$1"
  say "dumping the database"
  docker exec ayonix-db pg_dump -U supabase_admin -d postgres -Fc > "$dir/database.dump"
  dump_row_counts "$dir/database.dump" > "$dir/counts"
  say "archiving the stored photos"
  docker exec ayonix-storage tar -C /var/lib/storage -czf - . > "$dir/storage.tar.gz"
  say "archiving the engine's data"
  engine_data_tar > "$dir/ayonix-data.tar.gz"
  get_env AYONIX_TAG > "$dir/version"
  migration_versions > "$dir/migrations"
}

cmd_backup() {
  local dir
  dir="$ROOT/backups/$(date -u +%Y%m%d-%H%M%S)"
  ( umask 077; mkdir -p "$dir" )
  dump_data "$dir"
  chmod -R go-rwx "$dir"
  say "backup: $dir ($(du -sh "$dir" | cut -f1))"
  say "it holds everyone's data and sign-ins: copy it somewhere safe, and keep it private"
}

# Puts the data in DIR (made by dump_data) back: the database's public, auth
# and storage data in one transaction, which also checks that every table has
# the rows the dump has, so if anything fails or differs nothing changes;
# then the stored photos and the engine's data. Everything but the database is
# stopped meanwhile and started again at the end.
#
# Returns 1 if the database was left as it was. Anything going wrong after its
# data is in stops the script instead: there is nothing to go back to then.
# (Each step checks itself: callers run this as an `if` condition, where
# bash's set -e does not apply.)
restore_data() {
  local dir="$1" tag services
  tag="$(get_env AYONIX_TAG)"
  services="$(compose config --services | grep -vx db | tr '\n' ' ')"
  say "stopping everything but the database"
  # shellcheck disable=SC2086  # one argument per service
  compose stop $services >/dev/null || { say "could not stop the services"; return 1; }

  say "restoring the database"
  if ! docker exec -i ayonix-db pg_restore --list < "$dir/database.dump" \
    | grep -E "^[0-9]+; [0-9]+ [0-9]+ (TABLE DATA|SEQUENCE SET) ($RESTORED_SCHEMAS) " \
    | grep -vE "$NOT_RESTORED" \
    | docker exec -i ayonix-db sh -c 'cat > /tmp/ayonix-restore.list'; then
    compose up -d >/dev/null
    say "could not read the database dump"
    return 1
  fi
  if ! {
    echo "begin;"
    echo "do \$\$ declare t text; begin
      select string_agg(format('%I.%I', schemaname, tablename), ', ') into t from pg_tables
      where schemaname in ('public', 'auth', 'storage')
        and (schemaname, tablename) not in (('auth', 'schema_migrations'), ('storage', 'migrations'));
      execute 'truncate ' || t || ' restart identity cascade';
    end \$\$;"
    docker exec -i ayonix-db pg_restore -f - --data-only --disable-triggers -L /tmp/ayonix-restore.list < "$dir/database.dump"
    if [ -s "$dir/counts" ]; then
      echo "create temp table ayonix_expected (t text, n bigint);"
      echo "copy ayonix_expected from stdin with (delimiter ' ');"
      cat "$dir/counts"
      printf '%s\n' '\.'
      echo "do \$\$ declare r record; got bigint; bad text := ''; begin
        for r in select t, n from ayonix_expected loop
          execute 'select count(*) from ' || r.t into got;
          if got <> r.n then bad := bad || format(' %s: %s in the backup, %s restored;', r.t, r.n, got); end if;
        end loop;
        if bad <> '' then raise exception 'the restored rows do not match the backup:%', bad; end if;
      end \$\$;"
    fi
    echo "commit;"
  } | docker exec -i ayonix-db psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres >/dev/null; then
    compose up -d >/dev/null
    say "the restore failed; the database is as it was"
    return 1
  fi
  [ -s "$dir/counts" ] && say "every table has the rows the backup has ($(wc -l < "$dir/counts") tables, $(awk '{s += $2} END {print s}' "$dir/counts") rows)"

  say "restoring the stored photos"
  docker run --rm -i -v "${PROJECT}_storage-data:/storage" --entrypoint sh "ayonix-frs/web:$tag" \
    -c 'find /storage -mindepth 1 -delete && tar -xzf - -C /storage' < "$dir/storage.tar.gz" \
    || die "the database is restored, but the stored photos could not be put back; run the restore or import again"
  if [ -f "$dir/ayonix-data.tar.gz" ]; then
    say "restoring the engine's data"
    docker run --rm -i -v "${PROJECT}_ayonix-data:/data" --entrypoint sh "ayonix-frs/web:$tag" \
      -c 'find /data -mindepth 1 -delete && tar -xzf - -C /data' < "$dir/ayonix-data.tar.gz" \
      || die "the database and photos are restored, but the engine's data could not be put back; run the restore or import again"
  fi

  say "starting everything"
  compose up -d >/dev/null || die "the data is restored, but the services did not start (sudo ayonix-frs status)"
  wait_stack 480 ayonix-auth ayonix-rest ayonix-storage ayonix-functions ayonix-web \
    || die "the data is restored, but not everything came up (above). Once it does: sudo ayonix-frs admin --force"
}

cmd_restore() {
  local dir="${1:-}" confirm="${2:-}"
  [ -n "$dir" ] || die "restore <backup folder> --yes"
  dir="${dir%/}"
  if [ ! -f "$dir/database.dump" ] || [ ! -f "$dir/storage.tar.gz" ]; then die "$dir is not a folder made by: sudo ayonix-frs backup"; fi
  if [ -f "$dir/migrations" ] && [ "$(cat "$dir/migrations")" != "$(migration_versions)" ]; then
    die "the backup is from another database version (deploy $(cat "$dir/version" 2>/dev/null || echo 'its version') first, then restore)"
  fi
  [ "$confirm" = --yes ] || die "this replaces all the data on this server with the backup's. Run again with --yes to go ahead"
  restore_data "$dir" || die "nothing was restored"
  # The backup has the administrator's password from when it was taken.
  cmd_admin --force
  check_console
  say "restored $dir"
}

# Settings that belong to the deployment rather than to the machine, and so
# move with an export: the key the sign-in tokens and API keys are signed with
# and those keys (sign-ins, and devices set up with a key, keep working), the
# engine's API key, the company, sign-up rules, email and the messaging and
# billing integrations. Not these: the database's password and the keys its own
# services were set up with, which belong to the new server's fresh database,
# nor where and how the console is served (site, TLS, ports), nor the engine
# (FACE_ENGINE), which is installed per machine.
PORTABLE_SETTINGS='JWT_SECRET ANON_KEY SERVICE_ROLE_KEY JWT_EXPIRY AYONIX_API_KEY AYONIX_COMPANY
  DISABLE_SIGNUP ENABLE_EMAIL_AUTOCONFIRM SMTP_ADMIN_EMAIL SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS SMTP_SENDER_NAME
  RESEND_API_KEY NOTIFY_EMAIL_FROM NOTIFY_ALLOW_PRIVATE_HOSTS TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_WHATSAPP_FROM META_WHATSAPP_PHONE_ID META_WHATSAPP_TOKEN
  STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET GATEWAY_RELEASE_PUBLISH_TOKEN FUNCTIONS_MEMORY_LIMIT AYONIX_PROFILE AYONIX_DEVICE'

need_gpg() {
  command -v gpg >/dev/null && return 0
  command -v apt-get >/dev/null || die "gpg is needed to encrypt and decrypt exports: install gnupg"
  say "installing gnupg"
  export DEBIAN_FRONTEND=noninteractive
  apt-get install -y -q gnupg >/dev/null 2>&1 || { apt-get update -q >/dev/null && apt-get install -y -q gnupg >/dev/null; }
}

# gpg with a keyring of its own, thrown away after: exports use a passphrase,
# never root's keys.
gpg_run() {
  local home rc=0
  home="$(mktemp -d)"
  GNUPGHOME="$home" gpg --batch --yes --quiet --pinentry-mode loopback "$@" || rc=$?
  rm -rf "$home"
  return "$rc"
}

# Everything this server holds, in one file for another server: the database
# (every company, person, photo record, face template, user, log and setting),
# the stored photos, the engine's data, the settings above, the administrator's
# sign-in, and a manifest with every table's row count and every file's
# SHA-256. Encrypted with AES-256 under a passphrase (gpg), unless
# --unencrypted. The importing server must run the same version of this
# software (same database migrations) and can be another architecture: the
# database moves as a logical dump.
cmd_export() {
  local out="" pf="" plain=0 site stamp work need free key value
  while [ $# -gt 0 ]; do
    case "$1" in
      --to) out="${2:?export --to FILE}"; shift 2;;
      --passphrase-file) pf="${2:?export --passphrase-file FILE}"; shift 2;;
      --unencrypted) plain=1; shift;;
      *) die "export: unknown option $1 (export [--to FILE] [--passphrase-file FILE] [--unencrypted])";;
    esac
  done
  [ -z "$pf" ] || [ -s "$pf" ] || die "no passphrase in $pf"
  [ "$plain" = 1 ] || need_gpg
  site="$(get_env AYONIX_SITE)"; stamp="$(date -u +%Y%m%d-%H%M%S)"
  [ -n "$out" ] || out="$ROOT/backups/ayonix-frs-export-${site:-server}-$stamp.tar$([ "$plain" = 1 ] || printf .gpg)"
  ( umask 077; mkdir -p "$(dirname "$out")" )
  [ ! -e "$out" ] || die "$out exists already"

  # Room for the unpacked parts and the file made from them.
  need=$(( ( $(psql_db -tAc "select pg_database_size('postgres')") \
             + $(docker exec ayonix-storage du -sk /var/lib/storage | cut -f1) * 1024 \
             + $(engine_data_kb) * 1024 ) * 2 + 100000000 ))
  free=$(df --output=avail -B1 "$(dirname "$out")" | tail -1)
  [ "$free" -gt "$need" ] || die "not enough space in $(dirname "$out"): $(( need / 1000000 )) MB needed, $(( free / 1000000 )) MB free"

  work="$(mktemp -d "$ROOT/backups/.export.XXXXXX")"
  chmod 700 "$work"
  # shellcheck disable=SC2064  # the folder is fixed now
  trap "rm -rf '$work'" EXIT
  dump_data "$work"

  say "adding the settings and the administrator's sign-in"
  ( umask 077
    for key in $PORTABLE_SETTINGS; do
      value="$(get_env "$key")"
      [ -z "$value" ] || printf '%s=%s\n' "$key" "$value"
    done > "$work/settings.env"
    cp "$ROOT/admin-login" "$work/admin-login" )
  psql_db -tA -F ' ' -c "select coalesce(model_version, 'unknown'), count(*) from public.face_embeddings group by 1 order by 1" \
    > "$work/template-versions"

  AYONIX_SITE="$site" AYONIX_TAG="$(get_env AYONIX_TAG)" AYONIX_ENGINE="$(engine_name)" \
  AYONIX_PG="$(psql_db -tAc 'show server_version')" python3 - "$work" <<'PY'
import datetime, hashlib, json, os, platform, socket, sys
work = sys.argv[1]
counts = {t: int(n) for t, n in (l.split() for l in open(os.path.join(work, "counts")) if l.strip())}
def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()
files = {}
for name in sorted(os.listdir(work)):
    path = os.path.join(work, name)
    files[name] = {"bytes": os.path.getsize(path), "sha256": sha256(path)}
versions = {v: int(n) for v, n in (l.split() for l in open(os.path.join(work, "template-versions")) if l.strip())}
manifest = {
    "format": "ayonix-frs-export/1",
    "created": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "source": {
        "host": socket.gethostname(),
        "architecture": platform.machine(),
        "site": os.environ["AYONIX_SITE"],
        "version": os.environ["AYONIX_TAG"],
        "engine": os.environ["AYONIX_ENGINE"],
        "postgres": os.environ["AYONIX_PG"],
    },
    "migrations": sum(1 for l in open(os.path.join(work, "migrations")) if l.strip()),
    "summary": {
        "companies": counts.get("public.tenants", 0),
        "users": counts.get("auth.users", 0),
        "people": counts.get("public.persons", 0),
        "face_templates": counts.get("public.face_embeddings", 0),
        "enrolment_photos": counts.get("public.enrollment_images", 0),
        "stored_files": counts.get("storage.objects", 0),
        "recognition_log_entries": counts.get("public.verification_logs", 0),
        "tables": len(counts),
        "rows": sum(counts.values()),
    },
    "template_versions": versions,
    "files": files,
}
with open(os.path.join(work, "manifest.json"), "w") as f:
    json.dump(manifest, f, indent=2)
PY

  say "writing $out"
  if [ "$plain" = 1 ]; then
    ( umask 077; tar -C "$work" -cf "$out" . )
  else
    if [ -z "$pf" ]; then
      pf="$out.passphrase"
      ( umask 077; random_alnum 40 > "$pf" )
    fi
    ( umask 077; tar -C "$work" -cf - . | gpg_run --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 \
        --s2k-count 65011712 --passphrase-file "$pf" -o "$out" )
  fi
  chmod 600 "$out"
  ( cd "$(dirname "$out")" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256" )
  python3 - "$work/manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1])); s = m["summary"]
print(f"exported: {s['companies']} companies, {s['users']} users, {s['people']} people, "
      f"{s['face_templates']} face templates, {s['enrolment_photos']} enrolment photos, {s['stored_files']} stored files; "
      f"{s['tables']} tables, {s['rows']} rows in all")
PY
  say "file:       $out ($(du -h "$out" | cut -f1))"
  say "checksum:   $out.sha256"
  [ "$plain" = 1 ] || say "passphrase: $([ "$pf" = "$out.passphrase" ] && printf '%s (made for this export)' "$pf" || printf '%s' "$pf")"
  say "it holds everyone's data, photos and sign-ins, and this server's keys: keep it private."
  [ "$plain" = 1 ] || say "copy the file and the passphrase to the new server separately, then there: sudo ayonix-frs import <file> --passphrase-file <passphrase file>"
}

# Takes an export made by `ayonix-frs export` on another server: checks it
# (every file's SHA-256, the database version, the engine), then with --yes
# replaces this server's data and settings with it. Deploy this server first,
# with the same version of this software as the one exported (the manifest
# says which): a fresh deploy is the expected starting point.
#   --check          check the file and say what it holds; change nothing
#   --keep-settings  keep this server's keys and settings and its
#                    administrator's sign-in (only the data is imported)
cmd_import() {
  local file="" pf="" check=0 yes=0 keep=0 work before key value line plain engine_prefix pass
  while [ $# -gt 0 ]; do
    case "$1" in
      --passphrase-file) pf="${2:?import --passphrase-file FILE}"; shift 2;;
      --check) check=1; shift;;
      --yes) yes=1; shift;;
      --keep-settings) keep=1; shift;;
      -*) die "import: unknown option $1";;
      *) [ -z "$file" ] || die "import: one file at a time"; file="$1"; shift;;
    esac
  done
  [ -n "$file" ] || die "import <export file> [--passphrase-file FILE] [--check] [--yes] [--keep-settings]"
  [ -f "$file" ] || die "no such file: $file"
  if [ -f "$file.sha256" ]; then
    ( cd "$(dirname "$file")" && sha256sum -c --status "$(basename "$file").sha256" ) \
      || die "$file does not match $file.sha256: it was damaged on the way, copy it again"
    say "the file matches its checksum"
  fi

  work="$(mktemp -d "$ROOT/backups/.import.XXXXXX")"
  chmod 700 "$work"
  # shellcheck disable=SC2064  # the folder is fixed now
  trap "rm -rf '$work'" EXIT
  plain=0
  tar -tf "$file" >/dev/null 2>&1 && plain=1
  if [ "$plain" = 1 ]; then
    tar -xf "$file" -C "$work"
  else
    need_gpg
    if [ -z "$pf" ] && [ -f "$file.passphrase" ]; then pf="$file.passphrase"; fi
    if [ -z "$pf" ]; then
      [ -t 0 ] || die "the export is encrypted: give its passphrase with --passphrase-file FILE"
      IFS= read -rs -p "passphrase: " pass; echo
      ( umask 077; printf '%s\n' "$pass" > "$work/.passphrase" ); pf="$work/.passphrase"
    fi
    say "decrypting"
    gpg_run --passphrase-file "$pf" --decrypt "$file" | tar -xf - -C "$work" 2>/dev/null \
      || die "could not decrypt $file: wrong passphrase, or not an export"
  fi
  [ -f "$work/manifest.json" ] || die "$file is not an export made by: sudo ayonix-frs export"

  python3 - "$work" <<'PY' || exit 1
import hashlib, json, os, sys
work = sys.argv[1]
m = json.load(open(os.path.join(work, "manifest.json")))
if m.get("format") != "ayonix-frs-export/1":
    sys.exit(f"error: unknown export format {m.get('format')!r}")
for name, f in m["files"].items():
    path = os.path.join(work, name)
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    if os.path.getsize(path) != f["bytes"] or h.hexdigest() != f["sha256"]:
        sys.exit(f"error: {name} in the export is damaged")
src, s = m["source"], m["summary"]
print(f"export of {src['site']} ({src['architecture']}, version {src['version']}, engine {src['engine']}), made {m['created']}")
print(f"  {s['companies']} companies, {s['users']} users, {s['people']} people, {s['face_templates']} face templates, "
      f"{s['enrolment_photos']} enrolment photos, {s['stored_files']} stored files; {s['tables']} tables, {s['rows']} rows")
print("  every file in it is intact")
PY

  if [ "$(cat "$work/migrations")" != "$(migration_versions)" ]; then
    die "this server runs another version of the database than the export ($(cat "$work/version")). Deploy that version here first (git checkout $(cat "$work/version"), then deploy.sh), import, then deploy the newest version"
  fi
  say "  this server has the same database version"
  case "$(engine_name)" in
    ayonix) engine_prefix=ayonix;;
    *) engine_prefix=arcface;;
  esac
  if [ ! -s "$work/template-versions" ]; then
    say "  the export has no face templates"
  elif awk '{print $1}' "$work/template-versions" | grep -qv "^$engine_prefix"; then
    say "  note: some face templates are from another engine than this server's ($(engine_name)): $(tr '\n' ' ' < "$work/template-versions")"
    say "        those people are matched only once this server runs that engine (sudo ayonix-frs use-engine ...) or after a re-sync"
  else
    say "  the face templates are from this server's engine ($(engine_name))"
  fi
  if [ "$check" = 1 ]; then
    say "the export can be imported here: run again with --yes (it replaces all the data on this server)"
    return 0
  fi
  [ "$yes" = 1 ] || die "importing replaces all the data on this server with the export's. Run again with --yes to go ahead (or --check to only check)"

  before="$work/before"
  ( umask 077; mkdir -p "$before"; cp "$ROOT/.env" "$before/.env"; cp "$ROOT/admin-login" "$before/admin-login" )
  if [ "$keep" = 0 ]; then
    say "taking the export's settings and administrator"
    while IFS= read -r line; do
      key="${line%%=*}"; value="${line#*=}"
      [ -n "$key" ] && set_env "$key" "$value"
    done < "$work/settings.env"
    write_admin_login "$(sed -n 1p "$work/admin-login")" "$(sed -n 2p "$work/admin-login")"
  fi
  if ! restore_data "$work"; then
    cp "$before/.env" "$ROOT/.env"; cp "$before/admin-login" "$ROOT/admin-login"
    compose up -d >/dev/null
    die "the import failed; this server's data and settings are as they were"
  fi
  cmd_admin --force
  check_console
  say "imported $(python3 -c "import json,sys; m=json.load(open(sys.argv[1])); print(m['source']['site'] + ' (' + m['created'] + ')')" "$work/manifest.json")"
  say "delete the export file and its passphrase once you are happy with this server"
}

# deploy/tencent/test-isolation.py against this server's own console. It signs
# up throwaway companies through the public API and tries to read, change and
# delete each other's people, photos and profiles; see the script.
cmd_test_isolation() {
  local base port
  command -v python3 >/dev/null || die "python3 is needed for this"
  [ -f "$ROOT/bin/test-isolation.py" ] || die "no $ROOT/bin/test-isolation.py: run deploy.sh"
  if [ "$(get_env AYONIX_TLS)" = proxy ]; then base="http://127.0.0.1:$(get_env AYONIX_HTTP_PORT)"
  else
    port="$(get_env AYONIX_HTTPS_PORT)"
    base="https://127.0.0.1${port:+:$port}"
  fi
  say "checking tenant isolation through $base (throwaway companies, removed afterwards)"
  # The address is this machine's own, so name the site it serves in the Host header.
  python3 "$ROOT/bin/test-isolation.py" --base "$base" --host "$(get_env AYONIX_SITE)" --insecure --env-file "$ROOT/.env" "$@"
}

cmd_status() {
  say "deployed: $(get_env AYONIX_TAG)  previous: $(get_env AYONIX_PREVIOUS_TAG)"
  say "address: $(get_env PUBLIC_URL)$([ "$(get_env AYONIX_TLS)" = proxy ] && printf ' (through this machine'"'"'s web server, to 127.0.0.1:%s)' "$(get_env AYONIX_HTTP_PORT)")"
  if engine_is_external; then say "recognition: $(engine_name), on the engine at $(engine_url)"
  else say "recognition: $(engine_name)  (Ayonix package: $(cmd_engine_status), ArcFace models: $(cmd_arcface_status))"
  fi
  compose ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
  say "engine: $(health_json)"
  say "database: $(psql_db -tAc 'select count(*) from supabase_migrations.schema_migrations' 2>/dev/null || echo '?') migrations, $(psql_db -tAc 'select count(*) from auth.users' 2>/dev/null || echo '?') users"
}

case "${1:-}" in
  prepare) shift; cmd_prepare "$@";;
  engine) engine_name;;
  engine-url) engine_url;;
  engine-status) cmd_engine_status;;
  arcface-status) cmd_arcface_status;;
  install-engine) cmd_install_engine "${2:?install-engine <tarball>}";;
  install-arcface) shift; cmd_install_arcface "$@";;
  use-engine) shift; cmd_use_engine "$@";;
  pull) cmd_pull;;
  activate) [ -n "${2:-}" ] || die "activate <tag>"; shift; cmd_activate "$@";;
  migrate) cmd_migrate;;
  admin) shift; cmd_admin "$@";;
  reset-second-step) shift; cmd_reset_second_step "$@";;
  rollback) cmd_rollback;;
  backup) cmd_backup;;
  export) shift; cmd_export "$@";;
  import) shift; cmd_import "$@";;
  test-isolation) shift; cmd_test_isolation "$@";;
  restore) shift; cmd_restore "$@";;
  status) cmd_status;;
  logs) shift; compose logs -f --tail 100 "$@";;
  login)
    [ -f "$ROOT/admin-login" ] || die "no administrator yet: run a deploy"
    say "console:  $(get_env PUBLIC_URL)"
    say "email:    $(admin_email)"
    say "password: $(admin_password)";;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 64;;
esac
