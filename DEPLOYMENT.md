# Deployment and upgrade

The system runs on one Linux server with Docker Compose. The full guide,
including the first installation, is
[deploy/tencent/README.md](deploy/tencent/README.md). This page covers what
the enterprise release adds and how to upgrade an existing server safely.

Nothing here was run against a production server as part of this work. The
upgrade was exercised on a local stack built from the same migrations and the
same functions runtime.

## Before you upgrade

1. **Back up.** On the server:

   ```bash
   sudo ./server.sh backup
   ```

   It writes the database, sign-ins, stored files and engine data to
   `backups/<timestamp>` and prints the path. Copy it off the server.

2. **Know the way back.** `sudo ./server.sh rollback` returns the containers to
   the previous release. The database keeps its schema: every migration in this
   release only adds (tables, columns with defaults, functions, policies), so
   the previous console and functions run against the upgraded database. To
   return the data itself, use `sudo ./server.sh restore <backup dir>`.

## Upgrade

Deploy as usual (`deploy/tencent/deploy.sh`, or `server.sh pull` then
`server.sh activate`). The deploy applies new migrations in order and stops if
one fails.

What the migrations do to an existing database:

| Migration | Adds | Touches existing rows? |
|---|---|---|
| `20261229100000_enterprise_foundation` | roles, permission table, sites/buildings/floors, camera groups, site access, entitlements, `floor-plans` bucket | Adds nullable columns to `cameras` and `tenant_licenses`. No row is rewritten. |
| `20261230100000_audit_trail` | hash-chained audit trail and triggers | No. |
| `20261231100000_incidents` | incidents, evidence, reviews, `incident-evidence` bucket | No. |
| `20270101100000_alert_rules` | rules, channels, outbox, in-app notifications | No. No rule exists until someone creates one, so behaviour is unchanged. |
| `20270102100000_notify_dispatch` | sender trigger and schedule | No. |
| `20270103100000_overview_investigation` | dashboard and investigation queries | No. |
| `20270104100000_investigation_rescan_score` | rescanned sightings show the rescan's score | No. |
| `20270105100000_incident_export_reviews` | exported incidents carry the current verdict on each match | No. |
| `20270106100000_live_layouts` | saved live-view layouts | No. |
| `20270107100000_enrolment_watchlists` | enrolment approval and end dates, company fields, CSV import, named watchlists, photo quality reports, camera faces held for review | **Yes, one.** Camera faces are no longer fused into templates automatically: they wait under Enrolment → Review for someone with the new `approve_enrollment` permission (admin, site admin, supervisor). Templates already learned are kept. Approval of new people is off until switched on; everyone enrolled before the upgrade stays approved with no end date. |
| `20270108100000_fleet_health` | device states, health history (7 days), diagnostics and log requests, system checks | **Yes, one.** Creating, changing or deleting devices, and ordering updates, needs `manage_edge` (admin, site admin, support) in the database too. A script that wrote to these tables as another role will be refused. Deploy the `gateway-api` function with it; older agents keep working but cannot answer diagnostics or log requests. |
| `20270109100000_reports` | reports, schedules and kept reports; a job every ten minutes | **Figures only.** The dashboard counts "unsure" reviews and stops counting rejected incidents as open. Without `pg_cron`, scheduled reports are not made; the page still works. |
| `20270110100000_sign_in_security` | second step at sign-in, the rule per company, `manage_security` for admins; rewrites how policies look up the caller | **Only for people who already have an authenticator:** they are asked for its code. Everyone else signs in as before until an administrator requires it. |
| `20270111100000_retention` | retention rules, legal holds, a job every fifteen minutes, a queue of files to delete | **No.** Nothing is deleted until an administrator sets a rule. Without `pg_cron` nothing is ever deleted; the page says so. |

Existing users keep their role. Existing licences keep working: an
`Enterprise` or `Local` key has every module.

## After the upgrade

- **Deploy the database, functions, relay and console together.** An older
  function or relay does not ask for the second step.
- **Take a backup before switching on retention.** What it deletes cannot be
  brought back; a restored backup contains it again until the job next runs.
- **A lost phone:** an administrator resets the step under Users. If nobody
  can, on the server: `sudo ayonix-frs reset-second-step <email>`.
- **A scheduled job calling `trial-cleanup` with `purge_expired`** must send
  the service key; the public key is refused now.
- **Alert emails** need an email provider key. Set `RESEND_API_KEY` and
  `NOTIFY_EMAIL_FROM` in the server's settings and restart the functions.
  Without them, email messages are marked failed with that reason; webhooks
  and Teams work without it.
- **Webhooks to a private address** (a system on the same network) are refused
  unless the host is listed in `NOTIFY_ALLOW_PRIVATE_HOSTS`.
- `server.sh migrate` points the database at the sender
  (`notify_dispatch_configure`). The Alert Rules page shows "sender not
  configured" if that did not happen.
- Check: sign in, open **Audit Trail** and run the integrity check; open
  **Alert Rules → Channels** and send a test.

## Exposure

Only ports 80 and 443 are public. The database, the recognition engine and
the internal services have no published port, and each deploy checks that
from outside. Do not publish them.

## Local stack for trying a release

```bash
scripts/dev-stack/stack.sh up          # database, sign-in, API, storage; all migrations
scripts/dev-stack/stack.sh functions   # edge functions in the server's runtime
scripts/dev-stack/console.sh           # console on http://127.0.0.1:5180
npm run test:integration
scripts/dev-stack/stack.sh down
```

Needs Docker. See [tests/integration/README.md](tests/integration/README.md).
