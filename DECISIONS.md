# Decisions

Short records of choices that shape the system, newest first. Each says what
was decided, why, and what it costs.

## D18. Nothing is deleted by age until a company says so, and never at once
Retention is off after the upgrade. Saving first shows how many records would
go; a stricter rule, or releasing a hold, waits a day before anything is
deleted. A legal hold is enforced in the database, so it also stops deletion
by hand. Records of an open case, and events with an alert under review, stay;
an unopened alert does not keep its event, or matched events would stay for
ever. **Why:** deletion cannot be undone. **Cost:** a wish to delete today has
to be done by hand. The audit trail is never deleted by age, because its
entries are chained; enrolled people and finished reports are not either.

## D17. The second step is checked where data is read, not only on the screen
The database's functions that say who the caller is answer "nobody" for a
session that owes its code. The edge functions and the live-view relay, which
read with the service key, ask the database first. **Why:** a check in the
console alone is passed by calling the API. **Cost:** every policy that names
the caller was rewritten to evaluate once per query, or reads would have become
slow. An administrator must have a second step before requiring it, so nobody
locks themselves out by accident. The sign-in service has no recovery codes:
a second authenticator, an administrator or the server command takes their
place. Until the chosen day, those without one see a notice and can work.

## D16. A scheduled report is kept, and only announced outside
The finished report is stored as it was counted and opened in the console;
email, webhook and Teams get a one-line summary and a link. **Why:** the
figures and camera names stay behind sign-in, roles and site limits, and a
later deletion or review does not silently change a report already read.
**Cost:** a recipient needs an account, and no PDF arrives by email.
Scheduling needs `manage_alert_rules`, because it decides what leaves by the
channels.

## D15. Devices answer diagnostics; nobody gets a shell
Support can ask a device for a fixed set of facts and its recent log lines.
The device removes secrets before sending, the request is audited, and there
is no way to run a command. **Why:** it answers most support questions without
opening a way into customer networks. **Cost:** a problem outside those facts
still needs someone on site.

## D14. Named watchlists sit beside the per-person watch, not in place of it
The existing "watch this person" entries (own channels and cooldown) are kept
as they are. Named lists are new tables (`watchlists`, `watchlist_members`)
with sites and an end date; a sighting of someone on an applicable list raises
the same `watchlist_match` alert, and a rule can ask for particular lists.
**Why:** existing customers' watch entries and alerts keep working unchanged.
**Cost:** two ways to watch a person; the Watchlist page shows both as tabs.

## D13. A camera never changes a template by itself
Before this stage a sure camera match was fused into the person's template at
once (on by default). Now the face is only kept, marked as awaiting review; it
enters the template when someone with `approve_enrollment` accepts it, and is
deleted when they discard it. Templates learned before the upgrade are kept.
No "automatic" setting is offered. **Why:** a wrong automated match would
otherwise teach the template the wrong face with nobody having looked, and the
project's rules require authorised review. **Cost:** the accuracy gain from
camera faces now waits for a person; an unattended queue means no gain.
The engine, thresholds and template format are untouched.

## D12. Console pages read permissions from the server
The role table lives in the database (`role_permissions()`); the console asks
`my_permissions()` at sign-in. The console keeps a fallback copy for an older
server, and a test compares the two. **Why:** two hand-kept tables had already
drifted during development. **Cost:** one extra call at sign-in.

## D11. The licence gate waits for the server's answer
The console treated "licence not loaded yet" as "no licence" for one render,
which sent a licensed user to the License page on every reload. The licence is
now "unknown" until the server has answered for the signed-in company.
**Cost:** none; a spinner shows slightly longer on a slow link.

## D10. Editions are entitlements in the database, signed by the licence
`STANDARD`, `PROFESSIONAL` and `ENTERPRISE` map to module lists in
`edition_modules()`. A signed key may add modules, set limits and a grace
period. The server enforces with `require_module()`; the console only reflects
it. Keys issued before editions keep everything they had. **Why:** server-side
enforcement, no change to the signing scheme, no surprise for existing
customers. **Cost:** module names are duplicated in three places (database,
function, generator); a test keeps them equal.

## D9. Expiry degrades, it does not stop
An expired licence enters grace (14 days unless the key says otherwise), then
falls back to Standard modules. Live view, matching, events and alerts keep
working and no data is removed. **Why:** a security system must not go dark
over paperwork.

## D8. Actions on other systems wait for a person
A rule action that leaves the system because of a face match (webhook, Teams,
email to a channel) is held until an operator confirms the match, unless the
rule's author turned that off. **Why:** similarity is not identity; an
irreversible action should not follow from a score alone.

## D7. Notifications go through an outbox in the database
Rules write rows; a function sends them. Claiming uses
`for update skip locked`; retries back off; a row is `dead` after five
attempts. **Why:** rule evaluation stays inside the transaction that recorded
the event, sending survives restarts, and nothing is sent twice.
**Rejected:** a message broker (another service to run, for volumes Postgres
handles easily).

## D7. Large live grids are thinned in the browser, not by a new video service
Only tiles in view are built, at most 16 show moving video (the camera's
low-resolution stream), and the rest show a still every 5 seconds.
**Why:** the existing gateway already serves a second stream and stills, so no
new component is needed, and a browser cannot decode hundreds of streams.
**Cost:** above 16 open cameras, live overlays follow only the tiles with
moving video. The limits are constants in `src/lib/liveLayout.ts` and have not
been tuned against real cameras.

## D6. Rules are evaluated in the database
`rule_dispatch` runs from triggers on events, alerts, cameras and devices.
**Why:** it sees exactly the rows row-level security protects, needs no extra
service, and cannot miss an event. **Cost:** rule logic is PL/pgSQL. It is
covered by integration tests against a real database.

## D5. The audit trail is a hash chain in the same database
Each entry stores the hash of the previous one; `audit_verify` recomputes the
chain. The table refuses update and delete. **Why:** tamper evidence without
another system. **Limit:** a database superuser can rewrite the whole chain;
exporting the head hash off-site (it is shown on the Audit page) closes that.

## D4. Integration tests run against the real stack
The suite starts PostgreSQL, GoTrue, PostgREST and storage in Docker and
applies the repository's migrations. **Why:** tenant isolation is a property
of policies and functions; a mocked client cannot test it.

## D3. No second recognition engine, no new template format
Investigation and photo search reuse the engine and the gateway API already in
place. Thresholds and preprocessing are unchanged. **Why:** accuracy is the
product; changing it needs measurement on customer-like data, which this work
did not have.

## D2. No Kubernetes
The system runs as Docker Compose on one server, with backup, restore and
rollback in `deploy/tencent/server.sh`. **Why:** that is what customers run
today and nothing measured calls for more. Revisit when one server's capacity
is measured to be the limit.

## D1. Extend, do not rebuild
New modules are new tables, functions and pages beside the existing ones. No
existing table lost a column, no migration rewrites data, and existing pages
keep their routes.
