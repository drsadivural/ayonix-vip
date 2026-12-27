#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# A local Supabase backend for development and integration tests: the same
# database, sign-in, API and storage images the self-hosted server runs
# (deploy/tencent/compose.yml), with every migration applied, and nothing
# else. No face engine, no Caddy: `npm run dev:stack` serves the console and
# forwards /auth/v1, /rest/v1 and /storage/v1 to these containers.
#
#   scripts/dev-stack/stack.sh up        start it and apply the migrations
#   scripts/dev-stack/stack.sh migrate   apply migrations not yet applied
#   scripts/dev-stack/stack.sh env       print the settings (keys, addresses)
#   scripts/dev-stack/stack.sh psql ...  psql as postgres
#   scripts/dev-stack/stack.sh down      stop it and delete its data
#
# Every secret here is a fixed development value. Never use them on a server.
# ──────────────────────────────────────────────────────────────
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
PROJECT="${AYONIX_DEV_PROJECT:-frsdev}"
STATE="${AYONIX_DEV_STATE:-$REPO/.dev-stack}"
SERVICES=(db auth rest storage)

JWT_SECRET="dev-only-jwt-secret-with-at-least-32-characters"
POSTGRES_PASSWORD="dev-only-password"

say() { printf '%s\n' "$*" >&2; }
die() { say "dev-stack: $*"; exit 1; }

# A JWT for a role, signed with the development secret.
jwt() {
  python3 - "$1" "$JWT_SECRET" <<'PY'
import base64, hashlib, hmac, json, sys
role, secret = sys.argv[1], sys.argv[2].encode()
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=")
head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
body = b64(json.dumps({"role": role, "iss": "supabase-dev", "iat": 1700000000, "exp": 4102444800}, separators=(",", ":")).encode())
sig = b64(hmac.new(secret, head + b"." + body, hashlib.sha256).digest())
print((head + b"." + body + b"." + sig).decode())
PY
}

write_env() {
  mkdir -p "$STATE"
  cat > "$STATE/compose.env" <<ENV
AYONIX_TAG=dev
AYONIX_SITE=localhost
PUBLIC_URL=http://localhost:8080
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
JWT_SECRET=$JWT_SECRET
ANON_KEY=$(jwt anon)
SERVICE_ROLE_KEY=$(jwt service_role)
SECRET_KEY_BASE=dev-only-secret-key-base-dev-only-secret-key-base-dev-only-secret
REALTIME_DB_ENC_KEY=devonlyenckey000
PG_META_CRYPTO_KEY=dev-only-pg-meta-crypto-key-0000
AYONIX_API_KEY=dev-only-engine-key
ENV
}

compose() {
  docker compose -p "$PROJECT" --project-directory "$REPO/deploy/tencent" \
    -f "$REPO/deploy/tencent/compose.yml" -f "$HERE/compose.override.yml" --env-file "$STATE/compose.env" "$@"
}

psql_db() { docker exec -i "$PROJECT-db" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }

ip_of() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$PROJECT-$1"; }

wait_healthy() {
  local deadline=$((SECONDS + 240)) name state
  for name in "$@"; do
    while :; do
      state="$(docker inspect -f '{{.State.Health.Status}}' "$PROJECT-$name" 2>/dev/null || echo missing)"
      [ "$state" = healthy ] && break
      [ $SECONDS -lt $deadline ] || die "$name is $state after 240 s (docker logs $PROJECT-$name)"
      sleep 2
    done
  done
}

# The same rule as deploy/tencent/server.sh: one transaction per migration,
# recorded in the table the Supabase CLI keeps.
cmd_migrate() {
  local file name version applied=0
  psql_db -c "set client_min_messages = warning; create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);" >/dev/null
  for file in "$REPO"/supabase/migrations/*.sql; do
    name="$(basename "$file" .sql)"; version="${name%%_*}"
    [ -n "$(psql_db -tAc "select 1 from supabase_migrations.schema_migrations where version = '$version'")" ] && continue
    if ! { echo "begin;"; cat "$file"; printf '\n;\ninsert into supabase_migrations.schema_migrations (version, name) values (%s, %s);\ncommit;\n' \
             "'$version'" "'${name//\'/\'\'}'"; } | psql_db >/dev/null; then
      die "migration $name failed"
    fi
    applied=$((applied + 1))
  done
  psql_db -c "notify pgrst, 'reload schema'" >/dev/null
  say "dev-stack: $applied migration(s) applied, $(psql_db -tAc 'select count(*) from supabase_migrations.schema_migrations') in all"
}

cmd_env() {
  # shellcheck disable=SC1091
  . "$STATE/compose.env"
  cat <<ENV
DEV_STACK_AUTH=http://$(ip_of auth):9999
DEV_STACK_REST=http://$(ip_of rest):3000
DEV_STACK_STORAGE=http://$(ip_of storage):5000
DEV_STACK_DB=postgres://postgres:$POSTGRES_PASSWORD@$(ip_of db):5432/postgres
DEV_STACK_ANON_KEY=$ANON_KEY
DEV_STACK_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY
DEV_STACK_JWT_SECRET=$JWT_SECRET
ENV
}

case "${1:-}" in
  up)
    write_env
    compose up -d "${SERVICES[@]}"
    wait_healthy "${SERVICES[@]}"
    cmd_migrate
    cmd_env > "$STATE/stack.env"
    say "dev-stack: up. Settings in ${STATE#"$REPO"/}/stack.env"
    ;;
  migrate) cmd_migrate ;;
  env) cmd_env ;;
  psql) shift; docker exec -i "$PROJECT-db" psql -X -U postgres -d postgres "$@" ;;
  down)
    [ -f "$STATE/compose.env" ] || write_env
    compose down -v --remove-orphans
    rm -rf "$STATE"
    ;;
  *) die "usage: stack.sh up | migrate | env | psql ... | down" ;;
esac
