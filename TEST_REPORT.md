# Test report

What was run, where, and the result. Date of the last full run: 2026-12-27.

## Where

A development container. The server side is a local stack built from this
repository: PostgreSQL, the sign-in service, PostgREST and storage from the
same images the deployment uses, all 68 migrations applied from empty, and the
edge functions in the deployment's function runtime. No recognition engine,
no cameras, no GPU, no production data. Nothing was deployed.

## Results

| Suite | Command | Before this work | Now |
|---|---|---|---|
| Console unit tests | `npm test` | 1104 passed, 4 skipped | **1484 passed, 4 skipped** (119 files) |
| Database and API, on the real stack | `npm run test:integration` | did not exist | **157 passed**, with the function runtime up |
| Function runtime end to end | same, with the runtime up | did not exist | included above |
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | clean | **clean** |
| Lint | `node scripts/lint-ratchet.mjs` | 325 errors, 29 warnings | **322 errors, 50 warnings** (no new errors; the new warnings are a hot-reload hint on files that export helpers beside components) |
| Build | `npm run build` | succeeds | **succeeds** |
| First download | `node scripts/bundle-budget.mjs` | 1,012 kB (303 kB compressed) | **1,028 kB (308 kB compressed)**; 4 kB over the 1,024 kB target, inside the check's limit of 1,127 kB |
| Inference server | `python -m pytest tests` in `inference-server/` | 245 passed, 2 skipped | not re-run (no change to that code) |
| Camera gateway | `python -m pytest gateway/tests` | 332 passed, 7 skipped with OpenCV installed; one file failed to load without it | **341 passed, 7 skipped** |

The CI workflow gained a job that runs the integration suite. No CI run has
been observed on the pull request, so that job is unproven in CI.

## What the integration suite proves

Each test signs in real users of at least two companies and calls the real API.

| File | Tests | Covers |
|---|---|---|
| `foundation.itest.ts` | 21 | Tenant isolation on every new table; the role table; site scope; placing cameras; deleting a building or site that holds cameras; editions, grace and expiry; console/server permission drift |
| `audit-incidents.itest.ts` | 18 | Audit entries written by themselves; nothing secret recorded; the chain detects an altered or removed entry; concurrency; human review; the incident workflow, evidence hashes, export, licence gating, site scope |
| `alert-rules.itest.ts` | 23 | Rule validation; channel secrets never read back; held actions on confirm and reject; conditions, schedules, cooldown, hourly ceiling, escalation; outbox retry and concurrent claims; simulation; in-app notifications |
| `notify-dispatch.itest.ts` | 4 | The trigger that wakes the sender; its key; delivery status |
| `notify-e2e.itest.ts` | 2 | The real function refuses private and metadata addresses and unconfigured email, and refuses callers without the key |
| `overview-investigation.itest.ts` | 9 | Dashboard figures with every filter; identity search, its audit entry, rescan scores, permissions, licence and site scope; alert actions by role |
| `live-layouts.itest.ts` | 7 | Saved layouts: ownership, sharing, site limits, isolation between companies |
| `fleet-health.itest.ts` | 16 | Device states and reasons; samples and history; who may ask for diagnostics and logs, and read them; placing devices; the system checks; direct writes to device tables refused |
| `reports.itest.ts` | 11 | Figures against known records; time zones and a clock change; site scope, roles, licence, other companies; one report per period; announcements; deleted schedules keep their reports; two dashboard corrections |
| `sign-in-security.itest.ts` | 9 | Real codes: a password alone reads nothing, by table, function, file or edge function; the rule and its starting day; who may set and reset it; what is audited; who may purge trial companies |
| `retention.itest.ts` | 10 | What goes and what stays; the day's wait; holds by person, site, camera and period, also against deletion by hand; files deleted by the real function; other companies and roles |
| `enrolment-watchlists.itest.ts` | 27 | Approval and who may give it; people awaiting approval, refused or past their end date are not matched; a camera face changes no template until approved, and is deleted when discarded; named lists by site and end date, their alerts and the rule condition; company fields; file import (check, commit, update by ID, refusals); photo quality reports; history; isolation between companies |

## Checked in a browser

Each new page was driven in Chromium against the local stack at 1440×900 and
390×844 and the results confirmed in the database. A final pass over all of
them after the last changes showed no console errors and no page wider than
the screen. A selection of screenshots is in `docs/screenshots/`.

**Sign-in security and retention (fifth stage).** With codes computed as an
authenticator app does: set up, a wrong code refused, the rule required for
everyone, a second browser stopped at the code and let in with it, an account
without one made to set it up, and the notice before the starting day. A
retention rule was previewed and saved; a hold was placed and released; both
showed in the audit trail. Arabic and 390 px were looked at. No page errors;
nothing wider than the screen. No phone scanned the QR code.

**Reports (fourth stage).** The 30-day report showed 43 demo events; it was
printed (A4, no console around it) and a schedule was created, run by the
database's own function, listed and opened. The day labels collided on a
phone; corrected and looked at again. No console errors; nothing wider than
the screen at 390 px. The CSV download was tested in unit tests only.

**Devices & Health (fourth stage).** A real gateway agent was paired with the
local stack, reported its health, and answered a diagnostics and a log request
from the page.

**Enrolment and watchlists (third stage).** A CSV file of four rows was
checked and imported (one person added, one updated by ID, two refused with
their reasons, one unknown column reported). The approval switch was turned on
and off. A person awaiting approval and a camera face awaiting review were
approved from the queue and left it. A named list was created and a person
added. Photos were measured with the real detector: a sample portrait graded
good, a blurred dark copy "no face found". The state filter and chips matched
the database. The rule editor showed the watchlist condition. No console
errors from these pages; nothing wider than the screen at 390 px.

**Live monitoring (second stage).** With 1,000 demo cameras: every layout up
to 32×32 opened; in 32×32 the browser built 77 of 1,024 tiles and requested no
moving streams; scrolling to the far corner built that corner and dropped the
first; a tile was dragged to another place and swapped; one was removed and the
rest stayed put; zoom reached 1.5× from the menu; a layout was saved as shared,
the page reloaded with its arrangement intact, and the saved layout reopened
with every camera in the same place. No console errors. At 390×844 the page is
one scrolling column and no wider than the screen. The demo cameras have no
video, so no picture, overlay or frame rate was seen.

| Page | Driven end to end | Not seen |
|---|---|---|
| Dashboard | filters, tiles, chart, failure and retry; five figures matched SQL | grace/expired licence tile; Arabic |
| Incidents | create, comment, full status walk, assign, evidence upload and download with matching hash, review, three exports, create from alert, viewer and operator roles, Arabic | large evidence files |
| Alert Rules | rule with every section, simulate, save, toggle, webhook channel, test message to its recorded outcome, refusal to delete a channel in use, bell | a delivery that succeeds; email and Teams channels; triggers other than watchlist match |
| Sites & Maps | buildings and floors, plan upload, drag placement with mouse and touch, field of view, reload, groups, site access, viewer role, Arabic | replace and remove plan; the site licence limit |
| Investigation | identity search, three views, confirm and reject, add to case, export, cancel, Arabic | a photo search that returns results (no engine) |
| Audit Trail | list, filters, details, integrity check, export, Arabic | paging beyond one page |
| Licence | a development-signed Professional key with add-ons and an Enterprise key activated through the real licence service | grace and expiry in the console |

## Defects found and fixed during this work

| Defect | Where it was | Fix |
|---|---|---|
| A licensed user who reloaded a page was sent to the License page | existing console | the gate waits for the server's answer |
| Dashboard tiles showed enrolled people as "Total Cameras" and total cameras as "Cameras Online" | existing console | tiles rebuilt from one server query |
| Dashboard status dot never turned green | existing console | comparison corrected |
| Gateway tests could not load without OpenCV | existing test requirements | added |
| Photo searches were not recorded when the API was called directly | new work | recorded in the gateway API |
| A rescan sighting showed the event's original score | new work | shows the rescan's score |
| An exported incident showed verdicts as they were when linked | new work | export carries current verdicts |
| Deleting a building with placed cameras was refused | new work | trigger tolerates a floor that is already gone |
| Rule messages said "similarity 93%" | new work | "similarity score 0.93" |
| Notifications linked to the alert instead of the incident a rule opened | new work | incident is opened first |
| The live page was unusable on a phone: it kept room for the desktop side menu and put the panels side by side | `Verification.tsx`, existing | One scrolling column on a phone; the header and layout buttons scroll sideways |
| Opening another menu after zooming from a tile's menu closed it at once | new tile menu | The zoom items close the menu like the others |
| In narrow tiles the clock pushed the camera's name out of the header | new tile header | The clock is shown only when the tile is wide enough |
| Photo quality measured the detector's guesses as faces: a blurred photo with no usable face was reported as a 471-pixel face | new photo quality report, found in the browser check | Only detections of 0.5 confidence and above count |
| File import failed on any row with a problem ("malformed array literal") | new `persons_import`, found by the integration tests | Reasons are collected with `array_append` |

| The dashboard never counted reviews marked "unsure", and counted rejected incidents as open | `security_overview`, first stage | Corrected in `20270109100000_reports`, tested |
| Any member of a company could change or delete its devices, or order an update, by writing to the tables directly | existing policies, found by the fleet tests | Restrictive policies: only `manage_edge` |
| A caller with no company passed one permission check ("unknown" taken for "yes") | permission helpers, first stage | They answer "no"; tested |
| Anyone with the public key could have expired trial companies deleted | `trial-cleanup`, existing | Service key or platform administrator |
| "Auto-delete", "Retention period" and "MFA for all users" did nothing | Settings, existing | Replaced by working ones |
| The live-view relay opened video for a session that still owed its code | relay, found before release | It asks the database; run against the local stack |
| A deploy's own check would have failed once the administrator used a code | `server.sh`, found before release | It says recognition was not tried as them |
| Switches slid out of their track in Arabic | existing control | Mirrored |

## Not tested

- The QR code scanned by a real phone; the new part of `server.sh` in a whole deployment (the reset command alone was run against the local database).
- Retention over more than 50,000 events. Measured on the local stack: preview of 50,000 in 0.8 s, deletion of 10,000 in 1.7 s.

- A message about a scheduled report accepted by a real endpoint; reports over millions of events.
- The recognition service check with a running engine; the agent's diagnostics on Windows or an AI box.
- One incidents page test takes 3 s of its 5 s limit and failed once when four suites ran side by side; it passed alone and in the full run after.

- Anything needing a recognition engine: live matching, photo search results, and whether approved camera faces improve matching.
- The photo quality limits against a real set of enrolment photos: the report was run in a browser on one sample portrait and a degraded copy.
- Enrolment approval and end dates in on-premises offline mode (not built there).
- Upgrade of a database that already holds production data. The migrations only add, and were applied to an empty database and to the local one in steps.
- Load and performance. No benchmark was run and no performance claim is made. For large live grids, only the number of tiles built and streams requested was counted.
- Live pictures, overlays and frame rates in camera tiles: no cameras or engine on the local stack.
- Deployment scripts on a real server.
- Email delivery through the provider; a webhook or Teams message accepted by a real endpoint.
