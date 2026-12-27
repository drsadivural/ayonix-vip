# Architecture

Ayonix FRS is a visual intelligence and security platform: cameras and edge
devices send faces to a recognition engine, and operators work with the results
(live view, alerts, investigation, incidents) in a web console.

This document describes the system as it is in this repository. Where a part is
planned and not built, it says so.

## The parts

```mermaid
flowchart LR
  subgraph Site["Customer site"]
    CAM[Cameras: RTSP / ONVIF]
    GW[Camera gateway\nWindows / Linux agent\noptional on-device engine]
    CAM --> GW
  end

  subgraph Server["One server (deploy/tencent) or hosted Supabase"]
    WEB[Caddy: console + one public address]
    AUTH[auth: GoTrue]
    REST[rest: PostgREST]
    STO[storage]
    RT[realtime]
    FN[edge functions: Deno]
    DB[(PostgreSQL\nrow-level security\nRPC functions)]
    ENG[Recognition engine\nAyonix FRS 1:N or ArcFace\ninternal only]
    WEB --> AUTH & REST & STO & RT & FN
    AUTH & REST & STO & RT --> DB
    FN --> DB
    FN --> ENG
    DB -- pg_net + pg_cron --> FN
  end

  B[Browser / phone: React console] -- HTTPS --> WEB
  GW -- HTTPS, paired device token --> WEB
  FN -- HTTPS, signed --> EXT[Email provider, webhooks, Microsoft Teams]
```

| Part | Where | What it does |
|---|---|---|
| Console | `src/` | React 18, Vite, TypeScript, Tailwind and shadcn. Pages are lazy-loaded. Five languages (en, ja, ar, es, ru), right-to-left included. |
| Database | `supabase/migrations/` | PostgreSQL. Every table is under row-level security; anything that changes more than one row or needs a rule is a `security definer` function. |
| Edge functions | `supabase/functions/` | Deno. The licence service, the gateway API, verification, device pairing, billing, notification sending. |
| Recognition | `inference-server/` (FastAPI) and the engine container | Detection, templates and 1:N search. Not reachable from the internet. |
| Camera gateway | `gateway/` | A Windows or Linux agent beside the cameras: discovery, capture, optional on-device matching, upload of events. |
| Deployment | `deploy/tencent/` | Docker Compose for the whole system on one server, with backup, restore and rollback. |

## Tenancy and permissions

A **tenant** is a customer company. Every business table carries `tenant_id`,
and a row-level security policy on each compares it to the caller's company.
Below a company: **sites → buildings → floors**, and **camera groups** that cut
across them. A user can be limited to some sites (`user_site_access`); such a
user's reads of cameras, events, alerts and incidents are limited to those
sites by the same policies.

Roles: `admin`, `supervisor`, `operator`, `investigator`, `viewer`,
`support` (technical support), `site_admin`, `distributor_admin`, plus a platform
administrator flag. What each role may do is one table in the database,
`role_permissions()`. The server decides with `caller_can(tenant, permission)`;
the console asks `my_permissions()` and only hides what the server would refuse.
A test fails if the console's fallback copy of the table drifts from the server.

## Licensing and editions

A licence is a document signed with Ed25519. The private key never enters this
repository, the console or the server; the server holds only the public half.

- `scripts/generate-license.mjs` (vendor side) signs a key: customer, edition,
  expiry, camera count, optional server binding, and optionally add-on modules,
  limits and a grace period.
- The `license-api` edge function verifies the signature and stores the result
  in `tenant_licenses`.
- `tenant_entitlements(tenant)` in the database turns that into
  `{edition, state, modules, limits}`; `require_module(tenant, module)` refuses
  an action the licence does not include (error `PT402`).

An expired licence goes through a grace period and then drops to the Standard
modules. It never deletes data and never stops live view, matching, events or
alerts. A company whose licence predates editions keeps everything it had.
See [docs/LICENSE_EDITIONS.md](docs/LICENSE_EDITIONS.md) for the matrix.

## Events to alerts to incidents

```mermaid
flowchart LR
  E[Recognition event\nverification_logs] --> A[Alert\nalerts]
  E & A & H[Camera / device state] --> R{Alert rules\nrule_dispatch}
  R -->|in-app| N[user_notifications]
  R -->|email, webhook, Teams| O[notification_outbox]
  R -->|open| I[Incident]
  O --> S[notify-dispatch function] --> X[External system]
  E --> V[Human review\nconfirm / reject / inconclusive]
  V --> I
  I --> EV[Evidence with SHA-256] & EX[Export]
  E & A & R & V & I & EX --> AU[(Audit trail\nhash chain)]
```

- **Alert rules** (`alert_rules`): trigger, conditions, schedule, scope,
  priority, actions, cooldown, hourly ceiling, escalation. A rule fires at most
  once per event (idempotency key) and is evaluated inside the database, in the
  transaction that recorded the event.
- **Held actions.** An action that reaches another system because of a face
  match waits in the outbox as `held` until a person confirms the match. A
  rejected match discards it. In-app notifications are not held.
- **Delivery.** Rows in `notification_outbox` are claimed with
  `for update skip locked`, sent by the `notify-dispatch` function, and retried
  with backoff (1, 5, 15, 60, 240 minutes) before being marked `dead`. Webhooks
  are signed (HMAC-SHA256 over timestamp and body); private and link-local
  addresses are refused.
- **Incidents** have a number (`INC-YYYY-NNNNNN`), eight statuses with fixed
  transitions, assignment, comments, links to events and alerts (with a
  snapshot taken at link time), evidence files with their SHA-256, and an
  activity history.
- **Audit trail.** `audit_trail` is append-only; each entry carries the hash of
  the one before it. `audit_verify` walks the chain and reports where it
  breaks. Templates, images, passwords and keys are never written to it.

## Recognition: what was not changed

The recognition engine, its thresholds, preprocessing and template format are
untouched by the enterprise work. Investigation searches the events the engine
already produced; a photo search goes through the existing gateway API. There
is one engine and one template format.

A similarity score is the engine's score. Nothing in the system presents it as
a probability, and an automated match is "potential" until a person reviews it.

## Request path and trust boundaries

| Boundary | Control |
|---|---|
| Internet → server | Only 80 and 443 are published. Caddy terminates TLS and routes by path. |
| Browser → data | A signed-in user's JWT; row-level security decides every row. The anonymous key alone reads nothing tenant-specific. |
| Edge function → database | The service key, held only by the functions container. Functions check the caller before acting for them. |
| Database → function | `pg_net` call carrying a dispatch key that lives in a schema the API roles cannot read. |
| Server → external | Outbox sender: HTTPS, signed, no redirects followed, private ranges refused. |
| Gateway → server | A device token from a one-time pairing code. |
| Engine | No published port. Reached only by the functions container. |

## Local development stack

`scripts/dev-stack/stack.sh up` starts the real database, sign-in service,
PostgREST and storage in Docker and applies every migration.
`stack.sh functions` adds the edge functions in the same runtime the server
uses. `scripts/dev-stack/console.sh` serves the console against it, and
`npm run test:integration` runs the integration suite. Nothing in that path is
mocked. See [tests/integration/README.md](tests/integration/README.md).
