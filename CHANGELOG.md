# Changelog

## Unreleased: enterprise platform, first stage

### Added
- **A code at sign-in (MFA):** anyone can add an authenticator app under the account menu → Sign-in security. An administrator can require it of administrators and support staff, or of everyone, from a chosen day. The database, functions and live-view relay refuse a session that still owes its code. A lost phone is reset under Users, or on the server with `reset-second-step`.
- **Retention:** a company can have old recognition events, resolved alerts, closed incidents and messages deleted after a number of days, files included. Off until chosen; shows what would go before saving; starts a day later.
- **Legal holds:** a hold on a person, site, cameras or period stops deletion of what it covers, by anyone, until released with a reason.
- **Reports:** figures for any period up to a year with the period before, by day, hour, camera and site; CSV and print/PDF; daily, weekly and monthly reports kept in the console and announced on notification channels.
- **Devices & Health:** every device with its state and why, versions, a week of history, remote diagnostics and log collection with secrets removed, and eight checks of the system.
- **Enrolment:** approval of new people (optional, per company), an end date per person, company-defined fields, import from a CSV file with a check before anything is written, a photo quality report with advice on which photo to replace, and a history of every change to a person.
- **Watchlists:** named lists for the whole company or chosen sites, with an end date; alert rules can ask for particular lists.
- **Live monitoring:** layouts up to 32×32, drag-and-drop arrangement, saved and shared layouts, camera filters by status, site and group, tile status icons, digital zoom. Large grids build only the tiles in view and show at most 16 moving pictures.
- **Organisation:** sites, buildings, floors and camera groups; a user can be limited to chosen sites.
- **Roles:** eight roles with one permission table enforced by the server.
- **Editions:** Standard, Professional and Enterprise, with add-on modules, limits and a grace period in the signed licence; enforced by the server.
- **Audit trail:** append-only, hash-chained and verifiable, with a page to browse, check and export it. Biometric searches, reviews, exports, enrolment, rule, permission and licence changes are recorded.
- **Incidents:** case management with status workflow, assignment, comments, linked events and alerts, evidence with SHA-256, human review of matches, and export.
- **Alert rules:** triggers, conditions, schedules, actions, cooldown, escalation and simulation; email, webhook and Microsoft Teams channels; an outbox with retries; in-app notifications with a bell. Actions on other systems wait until a person confirms the match.
- **Sites & Maps:** floor plans, cameras placed by drag with field of view and live status, alert and incident badges.
- **Investigation:** find where an enrolled person was seen, review each potential match, add to a case, export.
- **Dashboard:** every figure from one server query, with site, building, floor, camera group and period filters.
- **Alerts:** "Create incident" from an alert.
- **Phone layout:** the side menu is a drawer on small screens.
- **Development:** a local stack with the real server side, an integration test suite on it, demo data, and a CI job.
- **Documentation:** architecture, plan, status, decisions, security, deployment, test report, licence editions.

### Changed
- **`trial-cleanup` with `purge_expired` needs the service key or a platform administrator.** It accepted anyone who had the console's public key, and deletes expired trial companies. A scheduled job that calls it with the public key now gets HTTP 403.
- The settings "Auto-delete after retention period", "Retention period" and "MFA for all users" are gone from the browser's settings. They were stored in one browser and did nothing. Values saved there start no deletion.
- **Changing devices needs the `manage_edge` permission everywhere** (admin, site admin, support). Until now the database accepted direct changes from any member of the company.
- The dashboard counts reviews marked "unsure" and no longer counts rejected incidents as open.
- **Camera faces need approval before a template learns them.** Until now a sure camera match updated the person's template at once. It now waits under Enrolment → Review for someone allowed to approve enrolments. Templates already learned are kept. After upgrading, tell an admin, site admin or supervisor to check the review queue.
- A person awaiting approval, refused, or past their end date is not matched by cameras or photo search. Nothing is deleted.
- Navigation is grouped into Monitor, Respond, Manage and Administration.
- Alert actions follow the permission table.
- Photo searches are recorded in the audit trail by the server.
- The console's first download is 12 kB larger.

### Fixed
- The live page can be used on a phone.
- A licensed user who reloaded a page was sent to the License page.
- Two dashboard tiles had the wrong labels, and the recognition status dot never turned green.
- The gateway's tests needed OpenCV, which its test requirements did not list.

### Unchanged on purpose
- The recognition engine, thresholds, preprocessing and template format.
- Existing pages, routes, tables and data. Every migration only adds.
- Who may use Event History's "search by photo".

### Upgrade notes
See [DEPLOYMENT.md](DEPLOYMENT.md). Back up first. Existing licences keep every module they had.
