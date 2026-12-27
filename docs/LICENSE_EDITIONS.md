# Licence editions

What each edition includes. The list is enforced by the server
(`edition_modules()` and `require_module()` in the database); the console only
reflects it. A test keeps this module list, the licence service and the key
generator in step.

| Module | Key | Standard | Professional | Enterprise |
|---|---|:-:|:-:|:-:|
| Live monitoring | `live` | ✓ | ✓ | ✓ |
| Image matching | `image_match` | ✓ | ✓ | ✓ |
| Video matching | `video_match` | ✓ | ✓ | ✓ |
| Enrolment | `enrollment` | ✓ | ✓ | ✓ |
| Events | `events` | ✓ | ✓ | ✓ |
| Alerts | `alerts` | ✓ | ✓ | ✓ |
| Investigation | `investigation` | | ✓ | ✓ |
| Advanced watchlists | `watchlists_advanced` | | ✓ | ✓ |
| Alert rules and notifications | `alert_rules` | | ✓ | ✓ |
| Incidents and cases | `incidents` | | ✓ | ✓ |
| Reports | `reports` | | ✓ | ✓ |
| Mobile | `mobile` | | ✓ | ✓ |
| Multiple sites | `multi_site` | | | ✓ |
| Edge device fleet | `edge_fleet` | | | ✓ |
| Maps and floor plans | `maps` | | | ✓ |
| Enterprise integrations | `integrations_enterprise` | | | ✓ |
| Security Copilot | `copilot` | | | ✓ |
| Audit trail | `audit` | | | ✓ |

A module in this table is an entitlement. Whether the feature behind it is
built is a separate question: see [IMPLEMENTATION_STATUS.md](../IMPLEMENTATION_STATUS.md).

## Rules

- **Existing customers.** A key issued as `Enterprise` or `Local` before
  editions existed has every module. Nothing was taken away.
- **Free test.** A company on the free test evaluates the Professional modules.
- **Add-ons.** A key can add single modules to its edition
  (`--add-ons maps,audit`), or list its modules exactly (`--modules ...`).
- **Limits.** Cameras always; sites, users and edge devices when the key says
  so. The camera and site limits are enforced by the server today; user and
  edge-device limits are recorded in the key and not yet enforced.
- **Expiry.** After the expiry date the licence is in grace (14 days unless
  the key says otherwise, 90 at most) and everything keeps working. After
  grace, the company has the Standard modules. Live view, matching, events and
  alerts never stop because of a licence, and no data is deleted.
- **Signing.** Keys are signed with Ed25519 by `scripts/generate-license.mjs`
  on the vendor's machine. The private key is never in this repository, the
  console or a server. See [LICENSE-GENERATOR.md](LICENSE-GENERATOR.md).

## Making a key

```bash
node scripts/generate-license.mjs --customer "Example Ltd" --edition Professional \
  --cameras 32 --days 365 --add-ons maps --sites 3 --type subscription
```

`--verify KEY` prints what a key holds.
