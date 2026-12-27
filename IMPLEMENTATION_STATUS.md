# Implementation status

One entry per module of the enterprise brief. Statuses: `NOT_STARTED`,
`IN_PROGRESS`, `IMPLEMENTED` (built, not fully verified), `TESTING`,
`VERIFIED` (built, automated tests pass, and seen working in the running
application at desktop and phone size), `BLOCKED` (needs something this
repository does not have). **Only `VERIFIED` counts as completed.**

Everything here was verified on a local stack built from this repository's
migrations and functions (real PostgreSQL, sign-in, API, storage and function
runtime). Nothing was deployed, and nothing was run against production data.
There is no recognition engine on that stack, so anything that needs live
recognition was not exercised end to end.

Last updated: 2026-12-27.

## Summary

| | Module | Status | Done |
|---|---|---|---|
| A | Security Dashboard | VERIFIED | 90% |
| B | Live Monitoring | VERIFIED for layouts, arrangement, saved layouts and large grids; pictures and overlays not seen (no cameras or engine here); recording and per-camera settings not built | 70% |
| C | Video Playback | BLOCKED | 0% |
| D | Visual Investigation | VERIFIED (identity); IMPLEMENTED (photo) | 80% |
| E | Image Search | existing, now audited; see D | existing |
| F | Enrollment and Watchlists | VERIFIED for approval, end dates, company fields, CSV import, named lists, history and review of camera faces; photo quality report VERIFIED in the browser on one sample photo; edge synchronisation and the offline gallery not done | 75% |
| G | Events | existing, unchanged | existing |
| H | Alert Center | existing; "Create incident" added, VERIFIED | existing + |
| I | Alert Rules | VERIFIED (delivery to a real endpoint not seen) | 85% |
| J | Incident and Case Management | VERIFIED | 90% |
| K | Maps and Floor Plans | VERIFIED (indoor); outdoor tiles not built | 80% |
| L | Security Copilot | NOT_STARTED | 0% |
| M | Reports and Analytics | VERIFIED (figures, scheduling, CSV, print); a scheduled report arriving at a real endpoint not seen | 85% |
| N | Camera Management | existing; site/building/floor and groups added | existing + |
| O | Edge and Server Management | VERIFIED for the fleet page, health history, site assignment, remote diagnostics and log collection; remote configuration, configuration backup, list synchronisation and staged updates NOT_STARTED | 55% |
| P | VMS Integrations | BLOCKED (ONVIF/RTSP exist) | existing |
| Q | User Management | IMPLEMENTED (roles and site access on the server; role picker for new roles not added to the existing page) | 60% |
| R | License Management | VERIFIED (server, generator); IMPLEMENTED (License page does not list modules yet) | 80% |
| S | System Health | VERIFIED for the eight checks on test data; recognition service not seen healthy (no engine here); server CPU, memory and disk not collected | 75% |
| T | Settings and Audit Logs | Audit trail VERIFIED; Settings unchanged | 80% |
| — | Foundations: tenancy, roles, sites, entitlements | VERIFIED | 95% |
| — | Mobile shell (responsive layout) | VERIFIED; installable PWA not built | 60% |

"existing" means the feature was in the application before this work and was
left as it was; it was covered only by the existing test suite, which passes.

---

## Foundations: tenancy, roles, sites, licence entitlements
- **Existing:** tenants, three roles, per-table row-level security, signed licences with a camera limit.
- **Added:** eight roles and one permission table (`role_permissions`, `caller_can`, `my_permissions`); sites → buildings → floors; camera groups; per-site access for a user; editions and modules (`edition_modules`, `tenant_entitlements`, `require_module`); licence keys that carry add-ons, limits and a grace period.
- **Status:** VERIFIED. **95%.**
- **Files:** `supabase/migrations/20261229100000_enterprise_foundation.sql`, `src/contexts/AuthContext.tsx`, `src/hooks/useModules.ts`, `src/components/ModuleGate.tsx`, `supabase/functions/_shared/license.ts`, `supabase/functions/license-api/index.ts`, `scripts/generate-license.mjs`.
- **Database:** new tables `sites`, `buildings`, `floors`, `camera_groups`, `camera_group_members`, `user_site_access`; nullable columns on `cameras`, `gateways`, `tenant_licenses`; bucket `floor-plans`.
- **Tests:** `tests/integration/foundation.itest.ts` (21), `src/test/licence-entitlements.test.ts` (5). All pass.
- **Known issues:** user and edge-device limits are in the key but not enforced. SSO not configured.
- **Next:** enforce the remaining limits; add the new roles to the User Management role picker.

## A. Security Dashboard
- **Existing:** a dashboard that counted in the browser with four queries; two tiles were mislabelled; no filters.
- **Added:** every figure from one server query (`security_overview`) for a chosen site, building, floor, camera group and period, kept in the address; eight tiles each linking to its detail page; events chart by hour or day; busiest cameras; loading, error and stale states. The status strip, gateway card, live activity and quick actions were kept.
- **Status:** VERIFIED. **90%.**
- **Files:** `src/pages/Dashboard.tsx`, `src/components/dashboard/*`, `supabase/migrations/20270103100000_overview_investigation.sql`.
- **Tests:** `tests/integration/overview-investigation.itest.ts`; `src/test/dashboard-*.test.ts(x)` (34) plus the existing dashboard tests. Five figures cross-checked against SQL.
- **Known issues:** edge-device and incident tiles narrow by site only (labelled as such). Grace/expired licence states and the "could not refresh" banner are unit-tested only. Arabic not checked in a browser for this page.
- **Next:** link gateways to buildings so every tile can narrow the same way.

## B. Live Monitoring
- **Existing:** live view page with camera tiles.
- **Added:**
  - Layouts 1×1, 2×1, 2×2, 3×3, 4×4, 8×8, 16×16 and 32×32; only those the available cameras can use are offered.
  - Every camera has a place: drag a tile onto another place to move or swap it (menu items do the same from the keyboard and on touch); removing one leaves the others where they are.
  - Saved layouts per user, optionally shared with the company by someone who may manage cameras (`live_layouts`, migration `20270106100000`). A camera the viewer may not see, or that was removed, comes back as an empty place.
  - Camera picker: search, online/offline filter, site and camera-group filter, "add all shown".
  - Tile status icons for detection, feature extraction, recognition and recording: green on, gray off, amber unavailable. Recognition shows unavailable when nobody is enrolled. Recording always shows off, because the system does not record.
  - Digital zoom (wheel, menu, drag to pan) up to 8×.
  - Large grids: only the tiles in view are built, and at most 16 tiles show moving video (low-resolution stream); the rest show a still refreshed every 5 seconds, and tiles out of view load nothing. Recognition connections follow the same limit above 16 open cameras.
  - The arrangement and layout are remembered in the browser across reloads.
  - The page now works on a phone: one scrolling column instead of side-by-side panels.
- **Measured (Chromium, 1600×950, local stack, 1,000 cameras open in 32×32):** 77 tiles built out of 1,024 places, about 2,400 page elements in total, no moving streams requested. This is a count of what the browser is asked to do, not a frame-rate or bandwidth measurement with real cameras.
- **Tests:** 27 unit tests of the grid rules, 22 component tests, 7 integration tests of saved layouts (ownership, sharing, site limits, tenant isolation), and a browser walkthrough at desktop and phone size.
- **Not verified:** pictures, overlays and frame rates in tiles: the local stack has no cameras and no recognition engine. In cloud mode the tiles show no picture at all, as before this work; only the on-premises mode has streams.
- **Not built:** authorised video recording (nothing records today; see C), a per-camera settings shortcut on the tile, saved layouts in on-premises offline mode.
- **Limits:** above 16 open cameras, live overlays and the matches feed cover only cameras currently showing moving video. The timeline shows the first 6 cameras. Dragging tiles needs a mouse; on touch, use the tile menu.
- **Status:** VERIFIED for the items under Added, with the gaps above. **70%.**
- **Next:** see streams with real cameras and measure frame rate and bandwidth; per-camera settings shortcut.

## C. Video Playback
- **Status:** BLOCKED.
- **Blocker:** the system stores events and snapshots, not continuous video. Playback needs a recorder or a VMS that keeps footage, and its API. None is in this repository or reachable from the development environment.

## D. Visual Investigation / E. Image Search
- **Existing:** Event History's "search by photo" and rescan, through the gateway API and the existing engine.
- **Added:** an Investigation page with the workflow search → review → evidence → confirm or reject → add to case → export; search by enrolled person on the server (`investigation_person_events`) with period, site, group, cameras and minimum score; list, timeline and by-camera views; human review; add to a new or existing incident; CSV export; cancel a running search. Photo search reuses the existing client and engine. Every search is recorded in the audit trail: identity searches in the database, photo searches in the gateway API.
- **Status:** identity search VERIFIED; photo search IMPLEMENTED (only the "engine not reachable" state could be seen locally). **80%.**
- **Files:** `src/pages/InvestigationPage.tsx`, `src/components/investigation/*`, `supabase/migrations/20270103100000_overview_investigation.sql`, `20270104100000_investigation_rescan_score.sql`, `supabase/functions/gateway-api/index.ts`.
- **Tests:** integration (9); `src/test/investigation-*.test.ts(x)` (30).
- **Known issues:** photo-mode filters apply in the browser after the search; period is 24 h / 7 d / 30 d / all; a cancelled identity search may already have been recorded; thumbnails not seen with real photos.
- **External dependency:** a running recognition engine to verify photo search.
- **Wording:** scores are "similarity score", never a probability; results are "potential match, unverified" until a person confirms.

## F. Enrollment and Watchlists
- **Existing:** individual and batch enrolment from photos, camera and video, several photos per person, duplicate check at enrolment, four categories (Employee, VIP, Visitor, Blacklist), per-person watch entries with their own alert channels, best-face selection and multi-frame fusion in the engine.
- **Added (migration `20270107100000`):**
  - **Approval.** A company can require approval of new people. Someone enrolled by a user who may not approve is not matched until an approver accepts them; nobody approves their own request. New permission `approve_enrollment` (admin, site admin, supervisor).
  - **End dates.** A person, a list and a list membership can each have an end date. After it, matching stops; nothing is deleted.
  - **Company fields.** Text, number, date or choice fields defined per company, optionally required, kept with each person.
  - **CSV import.** The file is read in the browser, every row is checked by the server without writing, then the good rows are imported. A row whose ID exists updates that person, changing only the columns in the file. Up to 2,000 rows; a file of the rows with problems can be downloaded.
  - **Named watchlists** for the whole company or chosen sites. A sighting of someone on an applicable list raises a watchlist alert, named after the list; alert rules gained an "On a watchlist" condition.
  - **Photo quality report** per enrolment photo, measured in the browser with the console's own face detector: photo size, face size, pose, sharpness, brightness, contrast, lower-face detail (cover), face points, and whether the engine made a template. It names the best photo and says which to replace and why. The score is a guide, not a probability, and takes no part in recognition.
  - **History** of a person: every change, approval, photo, list and template decision, from the audit trail.
  - **Camera faces wait for review.** A sure camera match is no longer fused into the template by itself (see DECISIONS D13). The reviewer sees the enrolment photo beside the camera face with the similarity score, and approves or discards.
  - Enrolment page: Review (with a count), Import file, settings, a state filter, state chips, and a record button on every person.
- **Tests:** 27 integration tests on the real database (approval, matching exclusion, end dates, review of camera faces, lists by site, alerts, rule condition, import, isolation between companies, audit), 24 unit tests (quality measures, CSV reading, states), 37 component tests, and a browser walkthrough at desktop and phone size.
- **Checked in a browser:** import of a 4-row file (1 added, 1 updated, 2 refused with reasons), approval switch, approving a person and a camera face, creating a list and adding a member, the rule condition. The quality report was run on one public-domain portrait (graded good) and a blurred, darkened copy (no face found); that is a check that it works, not an evaluation of its limits.
- **Not verified:** the quality limits against a real set of enrolment photos; whether the engine's templates of approved camera faces improve matching (no recognition engine on the local stack; the fusion itself is the existing code path, now run at approval).
- **Not built:**
  - Photos in a file import: people arrive without photos, which are added afterwards (batch enrolment from photos exists separately).
  - Approval covers new people, not photos added later to an approved person.
  - Approval and end dates are enforced where the cloud database matches faces. The on-premises offline gallery (`inference-server/app/offline_db.py`) was not changed or checked, and the new screens are hidden in offline mode.
  - Synchronisation of watchlists to edge devices.
  - Categories beyond the four built in (named lists and company fields cover most uses).
  - A reminder before an end date, and bulk approval.
- **Unchanged and not measured:** recognition thresholds, preprocessing, template format, best-face selection and multi-frame fusion.
- **Status:** VERIFIED for the items under Added, with the gaps above. **75%.**
- **Next:** offline gallery, approval of added photos, list synchronisation to edge devices, quality limits checked against real photos.

## H. Alert Center
- **Existing:** alert inbox with acknowledge, assign, resolve.
- **Added:** "Create incident" on an alert (links the alert and its event); alert actions now follow the permission table.
- **Status:** the addition is VERIFIED. Existing behaviour unchanged.

## I. Alert Rules
- **Existing:** none (alerts were raised by fixed logic).
- **Added:** rule engine in the database (twelve triggers, conditions, schedule with time zone, scope, priority, actions, cooldown, hourly ceiling, escalation, one firing per event); notification channels (email, webhook, Microsoft Teams) with write-only secrets; outbox with retry and backoff; a sender function with signing and address checks; in-app notifications and a bell; simulation against past events that sends nothing; actions on other systems held until a person confirms the match.
- **Status:** VERIFIED for rules, simulation, channels, the outbox and the bell. A delivery that *succeeds* at a real endpoint has not been seen. **85%.**
- **Files:** `supabase/migrations/20270101100000_alert_rules.sql`, `20270102100000_notify_dispatch.sql`, `supabase/functions/notify-dispatch/`, `supabase/functions/_shared/notify.ts`, `src/pages/AlertRulesPage.tsx`, `src/components/alert-rules/*`, `src/components/NotificationBell.tsx`.
- **Tests:** integration `alert-rules` (23), `notify-dispatch` (4), `notify-e2e` (2, run when the function runtime is up); unit `notify-sender` (18), `alert-rules-*` (39).
- **Known issues:** only the webhook channel and the watchlist trigger were driven in a browser; simulation covers five of twelve triggers; server-written message text is English only; a signing secret can be replaced but not cleared; push notifications, VMS events and MQTT actions are not built.
- **External dependencies:** an email provider key (`RESEND_API_KEY`) for email; a reachable endpoint for webhook or Teams.

## J. Incident and Case Management
- **Existing:** none.
- **Added:** incidents with numbers, eight statuses and fixed transitions, priority, assignment, comments, activity history, links to events and alerts with a snapshot, evidence files with SHA-256, human review of matches, export as JSON, timeline CSV and a print-ready report; all changes audited.
- **Status:** VERIFIED. **90%.**
- **Files:** `supabase/migrations/20261231100000_incidents.sql`, `20270105100000_incident_export_reviews.sql`, `src/pages/IncidentsPage.tsx`, `src/components/incidents/*`, `src/components/alerts/AlertDetail.tsx`.
- **Database:** `incidents`, `incident_links`, `incident_evidence`, `incident_activity`, `event_reviews`; bucket `incident-evidence`.
- **Tests:** integration `audit-incidents` (18); unit `incidents-*` (40).
- **Known issues:** no filter for unassigned and no total count in the list; no screen to link more events to an existing incident; PDF is the browser's print-to-PDF; large evidence files are hashed in memory (tested with a small file only); no retention policy.

## K. Maps and Floor Plans
- **Existing:** none.
- **Added:** site tree with buildings and floors; floor plan upload; cameras placed by drag (mouse and touch) with status colours and an editable field of view; alert and incident badges; a self-drawn site overview from coordinates; camera groups; per-user site access.
- **Status:** VERIFIED for indoor plans. **80%.**
- **Files:** `src/pages/SitesPage.tsx`, `src/components/sites/*`.
- **Tests:** integration (foundation); unit `sites-*` (42).
- **Known issues:** no outdoor tile map (deliberately: it must work with no internet; an OpenStreetMap layer is an optional later step); "replace plan" and "remove plan" are built but were not driven in a browser; the site licence limit path is unit-tested only.

## L. Security Copilot
- **Status:** NOT_STARTED.
- **Plan:** a provider-independent tool-calling layer over the existing queries (overview, incidents, investigation, audit), running as the signed-in user so permissions and tenant isolation hold, with redaction, no images or templates sent out, and every question audited (`copilot.query` is already an accepted audit action).
- **External dependency:** a model provider key to verify it.

## M. Reports and Analytics
- **Status:** VERIFIED for what is listed here.
- **Added:** the Reports page (Professional and Enterprise, permission `view_reports`): events, matches, alerts and time to handle them, incidents, human reviews, by day, by hour, by camera and by site, against the equal period before, in the reader's time zone and within their sites. CSV export and print/PDF, both audited before the file is made. Scheduled reports (daily, weekly, monthly) are kept as counted and announced on the notification channels with a short summary and a link.
- **Rules kept:** every figure is counted from stored records; what cannot be compared says so instead of showing a percentage; a match is labelled as a camera's opinion, apart from what people confirmed.
- **Evidence:** `tests/integration/reports.itest.ts` (11), `src/test/reports-page.test.tsx` (13), browser check with screenshots `docs/screenshots/reports-*.png`.
- **Not built:** choosing which sections a report has, Excel files, a PDF attached to the message (the link needs sign-in), re-running a past schedule by hand. A server that was down makes only the last period's report, not each one it missed.
- **Not seen:** a report message accepted by a real endpoint; speed on millions of events.

## N. Camera Management / O. Edge and Server Management / S. System Health
- **Existing:** camera pages, gateway pairing and the gateway page, gateway health on the dashboard.
- **Added (cameras):** site, building, floor, plan position and groups; rules can fire on camera, device and engine going offline.
- **Added (Devices & Health page, permission `view_system_health`):** every device with its state and the reasons for it, version and whether it is behind, cameras, last contact; placing a device at a site; a week of history (CPU, memory, disk, temperature, queue); diagnostics and recent log lines requested from the device, with secrets removed on the device; eight system checks (database, devices, cameras, recognition service, notifications, scheduler, licence, camera limit), each "unknown" when it cannot be told.
- **Edition:** history, diagnostics and logs need the Enterprise `edge_fleet` module; the overview and checks do not.
- **Evidence:** `tests/integration/fleet-health.itest.ts` (16), `src/test/fleet-page.test.tsx` (14), `gateway/tests/test_remote_support.py`; a real gateway agent was paired, sent heartbeats and answered both requests in the browser.
- **NOT_STARTED:** remote configuration, backup of a device's configuration, synchronising lists to devices, checking model versions, signed updates with rollback, staged rollout, the server's own CPU, memory and disk.
- **Known limits:** warning limits (disk 85/95 %, memory 90/95 %, CPU 95 %, temperature 75/85 °C) are chosen defaults, not settings. The recognition check updates only while a device reports. The agent was run on Linux only.

## P. VMS Integrations
- **Existing:** ONVIF discovery and RTSP through the gateway; outbound webhooks (module I).
- **Status:** BLOCKED for Nx Witness, Milestone and Genetec.
- **Blocker:** each needs the vendor's SDK or API licence and a test system. No connector is shown in the console, so nothing appears operational that has not been tested. MQTT is not built.

## Q. User Management
- **Existing:** user list, invite, three roles.
- **Added (server):** eight roles, permission table, site access (managed on the Sites page).
- **Status:** IMPLEMENTED. The existing User Management page still offers the original roles; the new ones can be assigned on the server but not yet from that page. SSO: not configured. **70%.**
- **Second step at sign-in (migration `20270110100000`):** VERIFIED. Set-up with a QR code, the code at sign-in, more than one authenticator, a company rule with a starting day, the state of each user, reset by an administrator or on the server. Enforced in the database, functions and live-view relay.
- **Evidence:** `tests/integration/sign-in-security.itest.ts` (9), `src/test/security-settings.test.tsx`, `src/test/route-guards.test.tsx`, `src/test/edge-mfa.test.ts`; driven in a browser with real codes at both sizes.
- **Known issues:** authenticator apps only; no recovery codes; the company's rule does not cover platform administrators.

## R. License Management
- **Existing:** signed licences, activation, camera limit.
- **Added:** editions, add-on modules, limits, grace period, server-side enforcement, generator options.
- **Status:** server and generator VERIFIED (a development-signed key was activated through the real licence service). The License page shows the edition but not the module list yet. **80%.**
- **Matrix:** `docs/LICENSE_EDITIONS.md`.

## T. Settings and Audit Logs
- **Added:** append-only, hash-chained audit trail with a verification function; an Audit Trail page with filters, details, integrity check and export.
- **Added (migration `20270111100000`):** retention per kind of record with a preview and a day's wait, legal holds, and deletion of the files.
- **Status:** audit trail, retention and legal holds VERIFIED. **85%.**
- **Evidence for retention:** `tests/integration/retention.itest.ts` (10), one of them deleting real files through the sender; `src/test/security-settings.test.tsx`; browser at both sizes.
- **Files:** `supabase/migrations/20261230100000_audit_trail.sql`, `src/pages/AuditTrailPage.tsx`, `src/components/audit/*`.
- **Tests:** integration (in `audit-incidents`); unit `audit-trail-*` (18).
- **Known issues:** the "who" filter lists actors from the newest 1,000 entries; no off-site anchoring of the head hash. Retention does not cover enrolled people, finished reports or the audit trail. The GDPR, "encrypt stored faces", SSO and IP allowlist switches are browser-only and do nothing.

## Mobile
- **Added:** the side menu is a drawer on small screens; all new pages were checked at 390 px with no page overflow.
- **Status:** responsive shell VERIFIED. An installable app (manifest, service worker, offline, push) is NOT_STARTED.
- **Known issue:** the existing Event History page is 4 px wider than a 390 px screen.

## Performance
- **Status:** NOT_STARTED. No performance target is claimed. No benchmark was run: there is no engine or representative data in the development environment. Recognition thresholds, preprocessing and template format were not touched.
- **Measured:** the console's first download is 1,028 kB (308 kB compressed), 16 kB more than before this work.
