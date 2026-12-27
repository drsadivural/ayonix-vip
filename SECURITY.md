# Security

How the system protects customer data, and what was reviewed in the
enterprise work. An earlier code audit is in
[docs/SYSTEM_AUDIT.md](docs/SYSTEM_AUDIT.md).

## Reporting a problem

Write to the maintainers privately; do not open a public issue for a
vulnerability. Include what you did, what happened and what you expected.

## Principles the code holds to

1. **The server decides.** Permissions, tenant boundaries and licence
   entitlements are enforced in the database (row-level security and
   `security definer` functions). The console hides what a role cannot do, but
   hiding is never the control.
2. **A match is not an identity.** Similarity scores are shown as scores. A
   match is "potential" until a person confirms it. Actions that reach other
   systems because of a match wait for that confirmation.
3. **Templates stay put.** Biometric templates are not written to logs, the
   audit trail, notifications, exports or any outside service. Enrolled
   templates are not updated from surveillance observations alone: a camera
   face offered to a template waits until someone with the permission to
   approve enrolments accepts it, and the decision is audited.
4. **Secrets are write-only.** A notification channel's secret can be set and
   replaced, never read back. No secret belongs in a tracked file; a test
   fails the build if one appears.
5. **Expiry never destroys.** A licence lapse removes access to premium
   modules after a grace period. It deletes nothing and stops no monitoring.

## Controls

| Area | Control | Where |
|---|---|---|
| Tenant isolation | `tenant_id` on every business table with a row-level security policy; storage paths start with the tenant; RPCs check `caller_can` | migrations; `tests/integration/foundation.itest.ts`, `deploy/tencent/test-isolation.py` |
| Site scope | A user limited to sites reads only those sites' cameras, events, alerts, incidents | `caller_site_scope()` and policies |
| Roles | Eight roles, one permission table in the database | `role_permissions()` |
| Licences | Ed25519-signed keys, verified by the server; private key off-server | `supabase/functions/_shared/license.ts` |
| Audit | Append-only, hash-chained, verifiable; records enrolment, deletion, biometric searches, watchlist changes, reviews, evidence exports, rule, permission and licence changes | `20261230100000_audit_trail.sql` |
| Evidence | SHA-256 recorded at upload and included in exports | `20261231100000_incidents.sql` |
| Outbound calls | HTTPS only, HMAC-signed, redirects not followed, private and link-local addresses refused unless explicitly allowed | `supabase/functions/_shared/notify.ts` |
| Rate and repeat limits | Per-rule cooldown and hourly ceiling; one firing per event | `20270101100000_alert_rules.sql` |
| Internal services | Database, engine and internal APIs have no published port; each deploy checks this from outside | `deploy/tencent/` |
| Dispatch trigger | The database calls the sender with a key kept in a schema the API roles cannot read | `20270102100000_notify_dispatch.sql` |

## Review of the enterprise work

Reviewed while building, each with an automated test unless noted.

| # | Question | Result |
|---|---|---|
| 1 | Can a user of company A read or change company B's sites, cameras, incidents, rules, channels, notifications, audit entries or evidence? | No. Tested per table and per function with two real companies. |
| 2 | Can a role do what its row in the table does not list? | No. Functions return `42501`. Tested for viewer, operator, investigator. |
| 3 | Can the console's idea of permissions drift from the server's? | A test compares them. |
| 4 | Can an audit entry be edited or removed through the API? | No. Update and delete are refused; `audit_verify` detects a changed row (tested by altering one as a superuser). |
| 5 | Does anything write a template, image or secret to the audit trail or a notification? | No. Payloads are built from named fields; channel secrets are stripped before auditing. Tested. |
| 6 | Can a webhook be pointed at an internal address (SSRF)? | Refused: loopback, private, link-local, metadata addresses and non-HTTPS. Redirects are not followed. Unit-tested; also run end to end against the real function runtime. |
| 7 | Can a channel secret be read back? | No. The table's secret column is not selectable by API roles. Tested. |
| 8 | Can a notification be sent twice, or lost on restart? | Claims use row locks with a lease; completion is idempotent. Concurrency tested. |
| 9 | Can a face match alone trigger an action outside the system? | Not by default: held until confirmed. Tested for confirm and reject. |
| 10 | Can a forged or edited licence unlock modules? | No. The signature covers the whole payload; unknown modules and out-of-range limits are dropped. Unit-tested. |
| 11 | Does licence expiry stop monitoring or delete data? | No. Tested: grace, then Standard modules. |
| 12 | Does a biometric search leave a trace? | Yes: `biometric.search` with who, what and how many results, for searches by identity (in the database) and by photo (in the gateway API, however it is called). Tested; the photo path was run against the real function runtime. |
| 13 | Can someone without the permission change a device or order an update by writing to the tables? | No longer. It was possible for any member of the company; restrictive policies now require `manage_edge`. Tested. |
| 14 | Do diagnostics or logs from a device carry secrets? | Known secret forms and the device's own keys are removed on the device before sending; requests are audited, and answers readable only with `manage_edge`. Tested with planted secrets; a secret in an unknown form could still pass. |
| 15 | Can a report show another company's or another site's figures? | No. Counted within the caller's company and sites; a whole-company report is hidden from people limited to sites. Tested. |
| 16 | Can someone with only the password read data where a code is due? | No, in the console or the API: tables, functions, files, edge functions and live view. Tested with real codes; for live view, the relay was run and refused such a session. |
| 17 | Could an account that belongs to no company call an administrator's function? | One, `security_overview`, answered it, with counts only. A permission check returned "unknown" where it had to return "no". Corrected for all functions; tested. |
| 18 | Who can have expired trial companies deleted? | Until now anyone with the console's public key. Now the service key or a platform administrator. Tested. |
| 19 | Can something under a legal hold be deleted? | Not by the retention job, by a user or through the storage API. Tested. A database superuser can switch the check off. |

## Known gaps

Stated plainly so they can be planned, not discovered.

- **SSO is not configured.** The sign-in service (GoTrue) supports SAML; it is
  not switched on or shown in the console.
- **The second step** is a code from an authenticator app only: no security
  keys, and no recovery codes. It is optional until a company requires it. A
  company's rule does not cover platform administrators, who belong to no
  company; they should each add an authenticator.
- **Four switches in Settings do nothing** beyond the browser they are set
  in: GDPR compliance mode, encrypt stored faces, SSO/SAML and IP allowlist.
  They were there before this work. Do not rely on them.
- **The audit chain is self-contained.** Someone with superuser access to the
  database could rewrite all of it. Export the head hash off-site on a
  schedule to close this.
- **Who may search by photo.** Every photo search is recorded in the audit
  trail by the server, under the searcher's name. In Investigation it needs
  the `biometric_search` permission. Event History's older "search by photo"
  is still open to every role that can see events, as it was before this
  work; restricting it is a one-line change that would take the feature away
  from today's operators and viewers, so it is left as a decision for the
  customer.
- **Retention does not cover** enrolled people and their templates (also past
  their end date), finished reports or the audit trail. Backups keep what was
  deleted until they are themselves removed.
- **User and edge-device licence limits** are carried in the key and not yet
  enforced.
- **Findings in docs/SYSTEM_AUDIT.md** that concern the gateway and the
  offline inference server were not re-examined in this work.
