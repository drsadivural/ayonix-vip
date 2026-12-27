# Changelog

## Unreleased: enterprise platform, first stage

### Added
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
