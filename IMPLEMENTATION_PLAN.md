# Implementation plan

How the existing Ayonix FRS application is being grown into the enterprise
platform, in what order, and why that order. Progress per module, with
evidence, is in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

## Ground rules

- Extend what exists. No rebuild, no second recognition engine, no change to
  thresholds, preprocessing or template format without measurement.
- Database changes only add. Every migration is safe for a database that
  already holds customer data, and the previous release still runs after it.
- The server enforces. Tenant isolation, permissions and licence entitlements
  are tested against a real database, not a mock.
- A phase is done when it is implemented, tested and seen working in the
  running application at desktop and phone size. Otherwise it is not done, and
  the status file says which state it is in.
- No fake figures and no pretend integrations. What needs hardware,
  credentials or a vendor SDK is recorded as blocked, with the exact blocker.

## Baseline (before any change)

| Check | Result |
|---|---|
| Console unit tests | 1104 passed, 4 skipped |
| Console build | succeeds |
| Lint | 325 errors, 29 warnings, held by a ratchet that forbids more |
| Inference server tests | 245 passed, 2 skipped |
| Gateway tests | 332 passed, 7 skipped, once OpenCV is installed (it was missing from the test requirements; added) |
| Database | no way to run migrations or policies locally; built first (the dev stack) |

Findings that shaped the order: no multi-site structure, three roles only, no
audit trail, no incident or rule engine, dashboard counted in the browser with
two mislabelled tiles, a licence gate that bounced licensed users on reload,
and no test that could prove tenant isolation.

## Order of work

**Stage 1. Foundations (done).** Everything later depends on these.
1. A local stack with the real database, sign-in, API, storage and functions,
   and an integration test suite on it.
2. Roles and one permission table; sites, buildings, floors, camera groups;
   per-site access; editions and entitlements.
3. Tamper-evident audit trail.

**Stage 2. Respond (done on the server; console in progress).**
4. Incidents and cases, evidence with hashes, human review of matches.
5. Alert rule engine, notification outbox and sender.
6. Dashboard and investigation queries.
7. Console: shell (grouped navigation, phone layout, permission and licence
   gates), then Incidents, Alert Rules, Sites & Maps, Investigation, Audit
   Trail and the dashboard.

**Stage 3. Operate (next).**
8. Live monitoring: saved layouts, larger grids, drag and drop, status icons,
   only rendering tiles in view. **Done**, except recording and a per-camera
   settings shortcut; streams not yet seen with real cameras.
9. Enrolment and watchlists: batch and CSV import, quality report, duplicate
   check, expiry, approval, versions. **Done** for approval, end dates,
   company fields, CSV import, named watchlists by site, photo quality report,
   history, and camera faces held for review; photos in a file import,
   approval of photos added later, the on-premises offline gallery and
   synchronisation of lists to edge devices are open.
10. Edge and server fleet page: health, versions, last contact, remote
    actions that already exist in the gateway API. **Done** for health,
    history, versions, site, diagnostics and logs; remote configuration,
    configuration backup, list synchronisation and staged, signed updates
    are open.
11. Reports: periods, comparison, export, print and schedules. **Done.**
12. Retention policies with legal hold; photo-search audit inside the gateway
    API; MFA. **Done**, except deletion of enrolled people past their end
    date. SSO is open: it needs a customer's identity provider to test with.

**Stage 4. Extend (needs things this repository does not have).**
13. Recorded video playback: needs a recorder or VMS that stores video. The
    system today stores events and snapshots, not continuous video.
14. VMS connectors (Nx Witness, Milestone, Genetec): each needs the vendor's
    SDK or API licence and a test system. ONVIF and RTSP already work through
    the gateway.
15. Security Copilot: a provider-independent tool-calling layer over the
    queries that exist (overview, incidents, investigation, audit), with
    redaction and audit. Needs a model provider key to verify.
16. Performance: measure first (events per second into rules, search latency
    at realistic gallery sizes, console load with many tiles), then optimise.
    Needs representative data and a GPU engine.

## How each phase is closed

1. Read the existing code for that area and reuse it.
2. Migration (additive) and functions; integration tests with at least two
   companies and the roles concerned.
3. Console page; unit tests; type check and lint.
4. Run it: drive the flow in a browser against the local stack, desktop and
   phone; keep screenshots in `docs/screenshots/`.
5. Update the status file, changelog and test report; commit.
