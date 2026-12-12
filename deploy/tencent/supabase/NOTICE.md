# Vendored from Supabase

Copied from [supabase/supabase](https://github.com/supabase/supabase), directory
`docker/`, at commit `6cf74b7e208c3682e80d6fc0046357675a48177d` (2026-12-11),
under the Apache License 2.0 (`LICENSE` here).

| Here | Upstream | Changed |
|---|---|---|
| `db/realtime.sql`, `db/webhooks.sql`, `db/roles.sql`, `db/jwt.sql` | `docker/volumes/db/` | no |
| `realtime/docker-entrypoint.sh` | `docker/volumes/realtime/` | no |
| `functions/main/*`, `functions/deno.jsonc` | `docker/volumes/functions/` | `main/index.ts`: functions named in `FUNCTIONS_SKIP_JWT` skip the JWT check, as `verify_jwt = false` does on the hosted platform |

The service images in `../compose.yml` are the versions upstream's
`docker-compose.yml` pins at that commit. To move to a newer upstream, compare
these files with the new commit and bump the image tags together.
