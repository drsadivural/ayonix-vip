#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS — the server side of deploy/tencent.
#
# deploy.sh copies this to /opt/ayonix-frs/bin/server.sh and runs it as root;
# it is also installed as `ayonix-frs` for whoever looks after the server:
#
#   sudo ayonix-frs status        what is running, the engine, the database
#   sudo ayonix-frs logs [svc]    follow the logs (web, db, auth, functions,
#                                 ayonix-server, ...)
#   sudo ayonix-frs login         the administrator's email and password
#   sudo ayonix-frs backup        dump the database and the stored photos to
#                                 /opt/ayonix-frs/backups
#   sudo ayonix-frs restore <dir> --yes
#                                 put a backup's data back (same version)
#   sudo ayonix-frs rollback      go back to the previous deploy's images
#   sudo ayonix-frs test-isolation
#                                 sign up throwaway companies and try to cross
#                                 from one to another; removes them again
#
# The steps deploy.sh drives:
#   prepare [--admin-email E] [--company C]
#                                 Docker, the layout, and every secret in
#                                 .env. Reads an optional administrator
#                                 password on stdin. Safe on every deploy.
#   engine-status                 ok | missing | changed
#   install-engine <tarball>      unpack and verify the Ayonix FRS package
#   pull                          fetch the Supabase images from their
#                                 registry; fails if the server cannot
#   activate <tag> --site S [--tls acme|internal|proxy] [--port N]
#            [--skip-jwt a,b] [--recreate]
#                                 --tls proxy: another web server on this
#                                 machine already has 80/443; the console
#                                 listens on 127.0.0.1:N (default 8780) for
#                                 it to forward the site to
#                                 load the shipped images, bring the database
#                                 up to date, start everything, make the
#                                 administrator, and check it all answers
#   migrate                       apply the database migrations not yet applied
#   admin [--force]               create the administrator, or reset its
#                                 password to the one in admin-login
#
# Layout (everything the deployment owns is under /opt/ayonix-frs):
#   compose.yml supabase/ bin/       shipped by deploy.sh
#   functions/ migrations/           the edge functions and the database
#                                    schema, shipped by deploy.sh
#   .env                             the secrets and settings; deploys keep it
#   admin-login                      the administrator's email and password
#   models/ayonix_frs_1n/            the engine package
#   images/                          the shipped images (docker save)
#   incoming/ backups/
# The data lives in Docker volumes: ayonix-frs_db-data (the database),
# ayonix-frs_storage-data (enrollment photos), ayonix-frs_ayonix-data.
# ──────────────────────────────────────────────────────────────
set -euo pipefail

ROOT="${AYONIX_ROOT:-/opt/ayonix-frs}"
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

admin_email() { sed -n 1p "$ROOT/admin-login" 2>/dev/null; }
admin_password() { sed -n 2p "$ROOT/admin-login" 2>/dev/null; }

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
  mkdir -p "$ROOT"/{bin,models/arcface,images,incoming,backups,functions,migrations}
  chmod 700 "$ROOT/incoming" "$ROOT/backups"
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

health_json() { docker exec ayonix-server python3 -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8100/health', timeout=5).read().decode())" 2>/dev/null || true; }

# ── the database ─────────────────────────────────────────────
psql_db() { docker exec -i ayonix-db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }

# Each migration runs in one transaction with its own record, so a failure
# leaves the database as the last good migration left it. The record table is
# the one the Supabase CLI keeps, so `supabase migration list` reads it too.
cmd_migrate() {
  local file name version applied=0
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
         | docker exec -i ayonix-server python3 -c "$ADMIN_PY")" || die "could not save the administrator"
  [[ "$uid" =~ ^[0-9a-f-]{36}$ ]] || die "the sign-in service returned no user id"
  # Platform administrator: every organisation, no licence needed.
  psql_db -c "update public.profiles set is_platform_admin = true where id = '$uid'" >/dev/null
  printf '%s\n' "$marker" > "$ROOT/.admin-applied"
  say "administrator: $email"
}

# ── checks ───────────────────────────────────────────────────
# An 8x8 white JPEG: no face in it, but the engine has to look to say so.
BLANK_JPEG='/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AB//Z'

# The console as a browser reaches it: TLS on 443, the page, the API key
# check, a real sign-in as the administrator, and the engine through the
# recognition function. With a domain this uses its real certificate, so it
# also proves the certificate was issued.
check_console() {
  local site tls url anon code body token deadline=$((SECONDS + 180))
  local -a curl_tls
  site="$(get_env AYONIX_SITE)"; tls="$(get_env AYONIX_TLS)"; anon="$(get_env ANON_KEY)"
  if [ "$tls" = proxy ]; then
    # Behind another web server: the console as that server reaches it.
    url="http://$site"
    curl_tls=(--noproxy "*" --connect-to "$site:80:127.0.0.1:$(get_env AYONIX_HTTP_PORT)")
  else
    url="https://$site"
    # To this machine, whatever the address resolves to from here (for an
    # IP, the public one may not loop back), still asking for the site by name.
    curl_tls=(--noproxy "*" --connect-to "$site:443:127.0.0.1:443")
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
    *)
      say "recognition: the functions could not use the engine: $(printf '%s' "$body" | head -c 300)"
      docker logs --tail 30 ayonix-functions 2>&1 | sed 's/^/  | /'
      return 1;;
  esac
}

# ── activate ─────────────────────────────────────────────────
cmd_activate() {
  local tag="$1" site="" tls="" port="" skip_jwt="" recreate="" previous
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --site) site="$2"; shift 2;;
      --tls) tls="$2"; shift 2;;
      --port) port="$2"; shift 2;;
      --skip-jwt) skip_jwt="$2"; shift 2;;
      --recreate) recreate=1; shift;;
      *) die "activate: unknown option $1";;
    esac
  done
  [ -n "$site" ] || site="$(get_env AYONIX_SITE)"
  [ -n "$site" ] || die "activate: --site (the domain or the server's IP) is needed the first time"
  [ -n "$tls" ] || tls="$(get_env AYONIX_TLS)"
  [ -n "$tls" ] || tls=acme
  case "$tls" in acme|internal|proxy) ;; *) die "--tls is acme, internal or proxy";; esac
  if [ "$tls" = proxy ]; then
    [ -n "$port" ] || port="$(get_env AYONIX_HTTP_PORT)"
    [ -n "$port" ] || port=8780
    if ! [[ "$port" =~ ^[0-9]+$ ]] || [ "$port" -lt 1024 ] || [ "$port" -gt 65534 ]; then die "--port wants a free port number from 1024 up"; fi
  fi
  [ "$(cmd_engine_status)" = ok ] || die "the Ayonix FRS engine is not installed: run deploy.sh with its package URL"
  engine_arch_check "$ENGINE" "the installed engine package"

  load_images "$tag"
  previous="$(get_env AYONIX_TAG)"
  set_env AYONIX_TAG "$tag"
  set_env AYONIX_SITE "$site"
  set_env AYONIX_TLS "$tls"
  set_env PUBLIC_URL "https://$site"
  if [ "$tls" = proxy ]; then
    set_env AYONIX_LISTEN ":80"
    set_env AYONIX_BIND 127.0.0.1
    set_env AYONIX_HTTP_PORT "$port"
    set_env AYONIX_HTTPS_PORT "$((port + 1))"
    set_env AYONIX_TRUSTED_PROXIES private_ranges
  else
    for key in AYONIX_LISTEN AYONIX_BIND AYONIX_HTTP_PORT AYONIX_HTTPS_PORT AYONIX_TRUSTED_PROXIES; do set_env "$key" ""; done
  fi
  [ -n "$skip_jwt" ] && set_env FUNCTIONS_SKIP_JWT "$skip_jwt"
  local -a up=(up -d --remove-orphans)
  [ -n "$recreate" ] && up+=(--force-recreate)

  say "starting the database"
  compose "${up[@]}" db auth rest storage
  wait_healthy 180 ayonix-db ayonix-auth ayonix-rest ayonix-storage || return 1
  # The sign-in and storage services create their own tables on first start;
  # the migrations refer to them, so they run after.
  cmd_migrate

  say "starting $tag on https://$site"
  compose "${up[@]}"
  # The functions are files on disk, read when the runtime starts.
  [ -n "$recreate" ] || compose restart functions >/dev/null
  say "waiting for the engine to load"
  if ! wait_healthy 480 ayonix-server ayonix-functions ayonix-web ayonix-realtime \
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
  wait_healthy 480 ayonix-server ayonix-functions ayonix-web && check_console
}

# ── backup and restore ───────────────────────────────────────
migration_versions() { psql_db -tAc "select version from supabase_migrations.schema_migrations order by version"; }

# The whole database in one consistent snapshot, the stored photos, and the
# database version they belong to.
cmd_backup() {
  local dir
  dir="$ROOT/backups/$(date -u +%Y%m%d-%H%M%S)"
  mkdir -p "$dir"
  say "dumping the database"
  docker exec ayonix-db pg_dump -U supabase_admin -d postgres -Fc > "$dir/database.dump"
  say "archiving the stored photos"
  docker exec ayonix-storage tar -C /var/lib/storage -czf - . > "$dir/storage.tar.gz"
  get_env AYONIX_TAG > "$dir/version"
  migration_versions > "$dir/migrations"
  chmod -R go-rwx "$dir"
  say "backup: $dir ($(du -sh "$dir" | cut -f1))"
  say "it holds everyone's data and sign-ins: copy it somewhere safe, and keep it private"
}

# Puts a backup's data (people, photos, users, settings: the public, auth
# and storage schemas) back into the database the migrations built, in one
# transaction: if any of it fails, nothing changes.
cmd_restore() {
  local dir="${1:-}" confirm="${2:-}" tag services
  [ -n "$dir" ] || die "restore <backup folder> --yes"
  dir="${dir%/}"
  if [ ! -f "$dir/database.dump" ] || [ ! -f "$dir/storage.tar.gz" ]; then die "$dir is not a folder made by: sudo ayonix-frs backup"; fi
  if [ -f "$dir/migrations" ] && [ "$(cat "$dir/migrations")" != "$(migration_versions)" ]; then
    die "the backup is from another database version (deploy $(cat "$dir/version" 2>/dev/null || echo 'its version') first, then restore)"
  fi
  [ "$confirm" = --yes ] || die "this replaces all the data on this server with the backup's. Run again with --yes to go ahead"
  tag="$(get_env AYONIX_TAG)"

  services="$(compose config --services | grep -vx db | tr '\n' ' ')"
  say "stopping everything but the database"
  # shellcheck disable=SC2086  # one argument per service
  compose stop $services >/dev/null

  say "restoring the database"
  docker exec -i ayonix-db pg_restore --list < "$dir/database.dump" \
    | grep -E '^[0-9]+; [0-9]+ [0-9]+ (TABLE DATA|SEQUENCE SET) (public|auth|storage) ' \
    | grep -vE ' (auth schema_migrations|storage migrations) ' \
    | docker exec -i ayonix-db sh -c 'cat > /tmp/ayonix-restore.list'
  if ! {
    echo "begin;"
    echo "do \$\$ declare t text; begin
      select string_agg(format('%I.%I', schemaname, tablename), ', ') into t from pg_tables
      where schemaname in ('public', 'auth', 'storage')
        and (schemaname, tablename) not in (('auth', 'schema_migrations'), ('storage', 'migrations'));
      execute 'truncate ' || t || ' restart identity cascade';
    end \$\$;"
    docker exec -i ayonix-db pg_restore -f - --data-only --disable-triggers -L /tmp/ayonix-restore.list < "$dir/database.dump"
    echo "commit;"
  } | docker exec -i ayonix-db psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres >/dev/null; then
    compose up -d >/dev/null
    die "the restore failed; the database is as it was"
  fi

  say "restoring the stored photos"
  docker run --rm -i -v "${PROJECT}_storage-data:/storage" --entrypoint sh "ayonix-frs/web:$tag" \
    -c 'find /storage -mindepth 1 -delete && tar -xzf - -C /storage' < "$dir/storage.tar.gz"

  say "starting everything"
  compose up -d >/dev/null
  wait_healthy 480 ayonix-auth ayonix-rest ayonix-storage ayonix-server ayonix-functions ayonix-web || return 1
  # The backup has the administrator's password from when it was taken.
  cmd_admin --force
  check_console
  say "restored $dir"
}

# deploy/tencent/test-isolation.py against this server's own console. It signs
# up throwaway companies through the public API and tries to read, change and
# delete each other's people, photos and profiles; see the script.
cmd_test_isolation() {
  local base
  command -v python3 >/dev/null || die "python3 is needed for this"
  [ -f "$ROOT/bin/test-isolation.py" ] || die "no $ROOT/bin/test-isolation.py: run deploy.sh"
  if [ "$(get_env AYONIX_TLS)" = proxy ]; then base="http://127.0.0.1:$(get_env AYONIX_HTTP_PORT)"
  else base="https://127.0.0.1"
  fi
  say "checking tenant isolation through $base (throwaway companies, removed afterwards)"
  # The address is this machine's own, so name the site it serves in the Host header.
  python3 "$ROOT/bin/test-isolation.py" --base "$base" --host "$(get_env AYONIX_SITE)" --insecure --env-file "$ROOT/.env" "$@"
}

cmd_status() {
  say "deployed: $(get_env AYONIX_TAG)  previous: $(get_env AYONIX_PREVIOUS_TAG)"
  say "address: https://$(get_env AYONIX_SITE)$([ "$(get_env AYONIX_TLS)" = proxy ] && printf ' (through this machine'"'"'s web server, to 127.0.0.1:%s)' "$(get_env AYONIX_HTTP_PORT)")  engine package: $(cmd_engine_status)"
  compose ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
  say "engine: $(health_json)"
  say "database: $(psql_db -tAc 'select count(*) from supabase_migrations.schema_migrations' 2>/dev/null || echo '?') migrations, $(psql_db -tAc 'select count(*) from auth.users' 2>/dev/null || echo '?') users"
}

case "${1:-}" in
  prepare) shift; cmd_prepare "$@";;
  engine-status) cmd_engine_status;;
  install-engine) cmd_install_engine "${2:?install-engine <tarball>}";;
  pull) cmd_pull;;
  activate) [ -n "${2:-}" ] || die "activate <tag>"; shift; cmd_activate "$@";;
  migrate) cmd_migrate;;
  admin) shift; cmd_admin "$@";;
  rollback) cmd_rollback;;
  backup) cmd_backup;;
  test-isolation) shift; cmd_test_isolation "$@";;
  restore) shift; cmd_restore "$@";;
  status) cmd_status;;
  logs) shift; compose logs -f --tail 100 "$@";;
  login)
    [ -f "$ROOT/admin-login" ] || die "no administrator yet: run a deploy"
    say "console:  https://$(get_env AYONIX_SITE)"
    say "email:    $(admin_email)"
    say "password: $(admin_password)";;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 64;;
esac
