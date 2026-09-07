# Ayonix FRSHUB — Code & Security Audit

Audit performed against commit `bfbcb3f` on branch `claude/system-code-audit-x4p908`, 7 September 2026.
Build, typecheck, test and lint results are measured from a clean install on this checkout; every
`file:line` reference was read directly. No application code was modified by this audit.

## Measured health

| Check | Result | Note |
|---|---|---|
| `npm run build` | passes | 13.4s, 2.09 MB bundle (596 kB gzip) |
| `tsc --noEmit` | passes | strict mode is off — see F9 |
| `npm test` | 69 / 69 pass | 5 files, vitest |
| `eslint .` | 382 problems | 354 errors, 28 warnings |
| `npm ci` | **fails** | lockfile out of sync — see F8 |

## System structure

Five independently deployed components share one Supabase project. The browser talks to Postgres
directly under row-level security, and to thirteen Deno edge functions that hold the service-role
key. Camera hardware is reached two ways: a Python gateway installed on the operator's LAN, and an
on-premise inference server for offline deployments.

| Component | Stack | Role | Size |
|---|---|---|---|
| `src/` | React 18, Vite, shadcn | Operator console — 26 routes, in-browser MediaPipe detection | 184 files, 38,214 lines |
| `supabase/functions/` | Deno edge | Verification, gateway, billing, watchlist, model mgmt, admin | 13 functions, 5,536 lines |
| `supabase/migrations/` | Postgres | 44 tables, all RLS-enabled, tenant-scoped | 33 migrations |
| `gateway/` | Python, FastAPI | LAN service: ONVIF/RTSP discovery, MJPEG relay, NVR, self-update | 81 files |
| `inference-server/` | Python, FastAPI | Offline face engine, tracker, ArcFace, Nx Witness bridge | 16 files |
| `cloudflare/relay-edge/` | Worker, Durable Object | Camera stream relay for cloud browsers over WSS | 13 files |

## Findings, ordered by fix priority

### F1 — Critical: the camera gateway serves 26 endpoints to the whole network with no authentication

`gateway/service/main.py`, `gateway/service/config.py:24`, `gateway/service/camera_registry.py:70`

The gateway's FastAPI service has no authentication of any kind. It binds every interface, sets a
fully permissive CORS policy, and on Windows actively opens inbound firewall rules for itself with
`profile=any` — which includes the Public profile used on hotel and café networks.

```
config.py:24   SERVICE_HOST = os.environ.get("AYONIX_GATEWAY_HOST", "0.0.0.0")
main.py:296    app.add_middleware(CORSMiddleware, allow_origins=["*"],
                                 allow_methods=["*"], allow_headers=["*"])
main.py:117    "profile=any"          # netsh advfirewall ... dir=in action=allow
grep -rn "Depends(\|HTTPBearer\|APIKeyHeader" gateway/service/   ->  no matches
```

`GET /v1/cameras` returns `SELECT * FROM cameras`, and that table stores `onvif_password` in
cleartext — camera credentials are readable by anyone who can reach the port. Also unauthenticated:
`POST /unpair`, full camera create/update/delete, `GET /v1/{camera_id}/mjpeg` (live video),
`GET /v1/logs`, and `POST /v1/update/apply`.

Because CORS is `*` and no credentials are required, this is not only a LAN issue: any web page the
operator visits can script requests to their own gateway and read the responses.

`gateway/README.md:23` documents the service as running on `127.0.0.1:17610`. It does not.

**Impact:** camera credentials, live video and camera control are available to any host on the same
network, and to any website the operator opens.

**Status: fixed on this branch.** Five changes, because the exposure was five things at once:

1. **Authentication.** New `gateway/service/auth.py` generates an API key on first run into
   `~/.ayonix-gateway/api_key` (mode 0600, directory 0700) and `main.py` applies it as an
   app-wide FastAPI dependency, so a new route is protected by default rather than by remembering.
   The key is accepted as `X-Ayonix-Token`, `Authorization: Bearer`, or `?token=`, and compared
   with `hmac.compare_digest`. `GET /health` stays open for liveness probes.
2. **Bind address.** `SERVICE_HOST` now defaults to `127.0.0.1`. Cloud streaming never needed an
   inbound port — the gateway dials out to the Cloudflare relay — and the bundled UI is
   same-origin. `AYONIX_GATEWAY_HOST=0.0.0.0` re-opens it deliberately.
3. **CORS.** The `["*"]` wildcard is replaced by the Vite dev origins only. This is what stops a
   page the operator visits from reading responses off the service.
4. **Firewall.** Runtime rules are skipped entirely on a loopback bind, and `profile=any` became
   `profile=private,domain` in both `main.py` and `packaging/windows/installer.iss`, so the port
   is never opened on the Public profile.
5. **Credential leak.** `camera_registry` splits into redacted accessors (`list_cameras`,
   `get_camera`) and explicit `*_with_secrets` ones used only by stream setup. API responses now
   carry `onvif_password: "__stored__"` and mask `user:pass@` in `rtsp_url`/`substream_url`.

The bundled console keeps working with no configuration: the service injects the key into the
`index.html` it serves, but **only for loopback clients**, so a LAN-bound gateway never hands the
key to a remote caller. From another machine the operator pastes the key once under
**Settings → Gateway API Key**. `gateway/README.md` documents all of this, replacing the line that
claimed the service was loopback-only when it was not.

Covered by `gateway/tests/test_auth.py` (29 cases). Verified end-to-end against the real app
object: `/v1/cameras`, `/unpair`, `/status`, `/v1/logs`, `/v1/rtsp/snapshot` and `/relay/status`
all return 401 unauthenticated; an authenticated read succeeds and contains no password; stream
setup still receives real credentials; no `Access-Control-Allow-Origin` is returned to a foreign
origin; and the served page carries the key for `127.0.0.1` but not for `192.168.1.77`.

### F2 — Critical: every Stripe webhook throws on a method that does not exist

`supabase/functions/stripe-webhook/index.ts:60-67`

The event-recording helper chains `.onConflict(...).ignore()` onto `.insert()`. That is the
PostgREST v1 API. Under supabase-js v2 — the version this function imports — `insert()` returns a
`PostgrestFilterBuilder`, which has neither method. Verified against the installed client:

```
$ node -e "const q = createClient(u,k).from('t').insert({a:1});
           console.log(q.constructor.name, typeof q.onConflict, typeof q.ignore)"
PostgrestFilterBuilder undefined undefined
```

`insertEvent()` is awaited at all seven call sites inside the main `try`, so every invocation raises
`TypeError` and falls through to the catch, which returns 500. Stripe treats that as failed delivery
and retries with backoff. The retry then re-runs the subscription mutation, because the dedupe guard
at the top of the handler reads `billing_webhook_events` — the table this same broken call was
supposed to populate. It is always empty, so no event is ever recognised as a duplicate. Stripe
disables endpoints that fail consistently for around three days.

Fix: `.upsert({...}, { onConflict: "provider,event_id", ignoreDuplicates: true })`.

**Impact:** billing state updates are retried indefinitely and never acknowledged; subscription
events are processed repeatedly; the webhook endpoint is on track to be disabled by Stripe.

**Status: fixed on this branch.** Switched to `upsert` with
`{ onConflict: "provider,event_id", ignoreDuplicates: true }`, and the recording error is now logged
rather than thrown, so bookkeeping can never fail a webhook whose business effect already landed.

### F3 — High: the license gate is dead code, no route is ever blocked

`src/App.tsx:67-86`

`RequireLicense` is written, complete and correct — and never rendered. `ProtectedRoute`, the wrapper
every one of the 26 routes actually uses, composes `RequireAuth` and `AppLayout` only.

```
$ grep -rn "RequireLicense" src/
src/App.tsx:67:function RequireLicense({ children }: { children: React.ReactNode }) {
```

`REQUIRE_LICENSE = true` in `src/lib/license.ts` therefore has no effect on access. The only
surviving consumer is a dismissable banner on the Dashboard.

Separately: license validation is entirely client-side — signature check, expiry and clock-rollback
all run in the browser — so even once wired up it is advisory rather than enforced. If licensing
needs to be real, the check belongs behind the edge functions.

**Impact:** licensing is not enforced anywhere in the product.

**Status: fixed on this branch.** The guards moved to `src/components/RouteGuards.tsx` and all 23
product routes now use a `LicensedRoute` wrapper; `/license` stays auth-only so an unlicensed user
can still reach it. Two things had to change for the gate to be safe to switch on: `AuthContext` now
exposes `profileLoaded`, because `loading` clears before the profile lands and `isTrial` reads false
in that window, and platform admins bypass the gate so a missing license cannot lock the vendor out
of the tenant console. Covered by `src/test/route-guards.test.tsx`.

### F4 — High: unauthenticated SSRF through the gateway's RTSP probes

`gateway/service/main.py:472-478`, `gateway/service/rtsp_handler.py:68-140`

`POST /v1/rtsp/test` and `POST /v1/rtsp/snapshot` accept an arbitrary `rtspUrl` and hand it to
`ffprobe` / `ffmpeg`. With no caller check (F1), any network peer can drive outbound connections from
inside the operator's network and read the result — the snapshot route returns a decoded JPEG.

Command construction itself is sound: both use `create_subprocess_exec` with an argument list, never
a shell, and `width` is typed `int` in the Pydantic model, so there is no filter-string injection.
The issue is purely the missing caller check on a network-egress primitive.

**Status: fixed on this branch.** F1 removed the *unauthenticated* case by putting these routes
behind the API key and binding loopback. What remained — an authenticated caller pointing `rtspUrl`
anywhere — is now closed by `gateway/service/url_guard.py`.

This is deliberately **not** a conventional SSRF filter. Cameras live on the operator's LAN, so
refusing private address ranges (the usual advice) would break the product entirely. The question is
not "is this address internal" but "could a camera URL legitimately ever be this". Three things
never can:

* **A non-RTSP scheme.** ffmpeg and ffprobe accept dozens of protocols, and the sharpest edge is
  `file:` — handing `file:///etc/passwd` to ffprobe reads a local file and returns what it found.
  `http:`, `concat:` and the rest are not camera streams either. Only `rtsp` and `rtsps` are allowed.
* **Link-local addresses.** `169.254.0.0/16` holds the cloud instance metadata endpoint;
  `fe80::/10` is the IPv6 counterpart. Unspecified and multicast addresses go too.
* **Control characters**, which make a URL malformed regardless.

Validation runs at three points, and the third is the one that matters: the two probe endpoints
(clear rejection), camera create/update (a 400 rather than a stream that fails obscurely later), and
**`ffmpeg_worker._build_args()` immediately before exec** — the only point every code path must pass
through. That last one is not belt-and-braces: the NVR import path calls `camera_registry.add_camera`
directly and bypasses the HTTP endpoint entirely, so a `substream_url` stored that way is caught
only there. Verified by storing one exactly that way and confirming the worker refuses it.

`AYONIX_RTSP_ALLOWED_HOSTS` takes a comma-separated list of hosts and CIDR ranges for deployments
that want a hard boundary; unset means no host restriction, so it cannot lock an operator out of
their own cameras.

**Known limit, asserted in the tests rather than left implicit:** hostnames are not resolved, so a
DNS name pointing at a link-local address is not caught unless an allowlist is configured. Resolving
here would be security theatre — ffmpeg resolves the name again when it connects, so any check would
be defeated by a DNS entry that changes between the two lookups.

**Not done, deliberately:** ffmpeg's own `-protocol_whitelist` would add defence in depth, but
ffmpeg is not installed in this environment and shipping an unverified flag into the live video
pipeline risks breaking real camera streams for a marginal gain over the scheme check. Recommended
for someone who can test against real hardware: `-protocol_whitelist rtsp,rtsps,rtp,udp,tcp,tls`.

Covered by `gateway/tests/test_url_guard.py` (41 cases), including ten legitimate LAN URLs that must
keep working — private ranges, IPv6 literals, credentials in the URL, hostnames — so the guard
cannot pass by being over-strict. Verified end-to-end against the real app object with a valid API
key: `file:`, `http:`, `concat:` and the metadata address are all refused at both probe endpoints,
a malicious `rtsp_url` is a 400 at create, a legitimate LAN camera still reaches ffprobe, and the
worker refuses a URL stored by the path that bypasses the endpoint.

### F5 — High: blob URLs created during render leak the enrollment batch into memory

`src/components/enrollment/BatchEnrollDialog.tsx:287, 321`

Both file lists call `URL.createObjectURL()` inside the JSX body, so every render allocates a fresh
blob URL for every visible row, and the file has no `revokeObjectURL` anywhere. Each URL pins the
full-resolution image in memory until the document is discarded.

`useBatchDedupe.ts` calls `onProgress` up to five times per file (lines 217, 226, 236, 242, 267), and
each call re-renders the whole list. A 200-image batch produces several hundred renders across 200
rows — tens of thousands of retained blob URLs.

Fix: derive each URL once per file (`useMemo` over `files`) and revoke on unmount.

**Status: fixed on this branch.** The URLs are now created once per selection in `handleFolderSelect`
and held in a ref alongside state, with both render sites reading `previewUrls[i]`.

Keying them on `files` — as the suggested fix above says — would have been wrong: legacy mode calls
`setFiles([...updated])` twice per file while processing, giving the array a new identity each time
even though the underlying `File` objects never change, so a `useMemo` over `files` would have
churned the URLs (revoke + recreate) on every status update and flickered the previews. Tying them
to the selection event instead means one allocation per file, full stop.

Revocation happens on a new selection, on close, and on unmount. The `files[i]?.file` optional chain
at the first render site is also gone: it admitted `undefined`, and `URL.createObjectURL(undefined)`
throws, so the row now renders the image only when a URL exists.

Covered by `src/test/batch-enroll-previews.test.tsx` (6 cases: one URL per file, no growth across
ten re-renders, revocation on re-selection, on unmount, on close, and no net leak over a full
select-reselect-unmount cycle). Confirmed load-bearing — 5 of the 6 fail against the previous code
and all pass against the fix.

### F6 — High: the offline inference server exposes person and face CRUD with no auth

`inference-server/app/main.py:199-200` and throughout

Same shape as F1 on the on-premise path: `allow_origins=["*"]`, no `Depends` anywhere, roughly forty
routes including `/register`, `/identify`, `/api/persons` (GET/POST/PATCH/DELETE), camera management,
MJPEG streams, and a debug family exposing raw frames and ffmpeg state.

The frontend matches this by design — `src/lib/offlineMode.ts` sends no auth headers when
`VITE_OFFLINE_MODE=true`, and `RequireAuth` in `App.tsx:53` returns children immediately in offline
mode. Defensible for an air-gapped install, but the entire product's access control is then a single
build-time flag, and the same image on a routable network is fully open. Worth an explicit
deployment note.

**Status: fixed on this branch.** `inference-server/app/auth.py` adds an API key enforced by a pure
ASGI middleware, so HTTP routes *and* the realtime recognition WebSocket are both covered — a route
dependency would not do, since raising `HTTPException` is not how Starlette refuses a WebSocket, and
that socket streams the same recognition data as the HTTP routes. Health probes and CORS preflights
stay open; everything else is refused. `allow_origins=["*"]` (which was paired with
`allow_credentials=True`) is replaced by an empty default, opt-in via `AYONIX_ALLOWED_ORIGINS`.

The browser needs no credential and the offline UX is unchanged. The stack already puts nginx in
front and proxies `/api/` and `/ws/`, so the key rides the proxy hop: `Dockerfile.ui` now writes an
nginx *template* that the official entrypoint runs `envsubst` over at boot, with
`NGINX_ENVSUBST_FILTER=^AYONIX_` so nginx's own `$host`/`$uri`/`$http_upgrade` survive. Both proxied
locations set `X-Ayonix-Token`. `src/lib/offlineMode.ts` is untouched.

Two callers had to be brought along, and missing either would have broken a working deployment:

* **`verification-api`** calls this server at three sites when `INFERENCE_SERVER_URL` is set (the
  "fastapi" provider). All three now send the key via a shared `inferenceHeaders()` helper, read from
  a new `INFERENCE_SERVER_TOKEN`.
* **The compose stacks.** The offline files require `AYONIX_API_KEY` with compose's `:?` syntax, so
  an unset key fails at `docker compose up` with a readable message rather than bringing up a stack
  that returns 401 for everything. `install-offline.sh` generates one automatically, so the scripted
  install stays a single step. The cloud-path compose files take it as an optional override.

Covered by `inference-server/tests/test_auth.py` (20 cases: key precedence and persistence, file
permissions, HTTP rejection for reads and writes, health and preflight exemptions, all three key
channels, non-ASCII query tokens rejected cleanly rather than 500, and the WebSocket closed with
1008 unkeyed but accepted with either the query token or the proxy header). A new CI job runs them
against a minimal `requirements-test.txt`, avoiding the insightface/onnxruntime wheels.

**Not changed:** `RequireAuth` in `src/App.tsx` still waves offline mode through, so the *UI* has no
login in an air-gapped install. That remains the documented design, and is a separate decision from
the server being reachable by anything on the network, which is what this finding was about.

### F7 — Medium: the gateway pairing token is written to a world-readable file

`gateway/service/config.py:60-64`

`GatewayConfig.save()` writes `gateway_token` — the long-lived bearer credential authenticating this
gateway to the cloud tenant — to `~/.ayonix-gateway/config.json` using default permissions. Neither
directory nor file is chmod'd, so on a shared machine it lands at 0644 under a 0755 directory. Set
`0o600` on the file and `0o700` on the directory after writing.

**Status: fixed on this branch.** `config.py` gained `restrict_path()` and `ensure_config_dir()`,
and `GatewayConfig.save()` now creates `config.json` via `os.open(..., 0o600)` rather than writing
it and chmod'ing afterwards, so the token is never briefly readable by other accounts. It chmods
after writing too, which repairs files left at 0644 by older versions, and keeps `CONFIG_DIR` at
0700.

The same treatment is extended to the other credential stores in that directory, which the finding
did not name but which hold the same class of secret: `~/.ayonix-gateway/api_key` (added by the F1
fix) and `cameras.db`, whose `onvif_password` column and RTSP URLs are cleartext — including the
`-wal`/`-shm` siblings WAL mode creates. `auth.py`'s private copy of the permission helper is gone
in favour of the shared one.

Verified end-to-end: after writing a pairing token, an API key and a camera row, every file in the
config directory is 0600 and the directory is 0700 — the check also asserts the token and camera
password really are present in those files, so it covers real data. The two permission tests were
confirmed to fail against the previous `save()` and pass against the new one.

Not addressed, and worth a separate decision: `save()` still truncates in place rather than writing
to a temp file and renaming, so a crash mid-write can leave a paired gateway with a corrupt config.
That is a durability question, not a permissions one.

### F8 — Medium: `npm ci` fails, the lockfile does not match package.json

```
npm error `npm ci` can only install packages when your package.json and
npm error package-lock.json are in sync.
npm error   Missing: @testing-library/dom@10.4.1 from lock file
npm error   Missing: @babel/code-frame@7.29.7 from lock file
npm error   Missing: aria-query@5.3.0 from lock file          (+5 more)
npm error   Invalid: lock file's picomatch@2.3.1 does not satisfy picomatch@4.0.7
```

Any CI job or container build using `npm ci` fails outright; `npm install` succeeds and then silently
resolves different versions than the lockfile pins. Three lockfiles for two package managers are
checked in (`package-lock.json`, `bun.lock`, `bun.lockb`), so which is authoritative is ambiguous.
Regenerate the npm lockfile, pick one manager, delete the others.

**Status: partially fixed on this branch.** `package-lock.json` was regenerated, so `npm ci` now
succeeds from a clean checkout — this had to happen for F14's CI workflow to install at all. Build,
typecheck, tests and lint were all re-run against the fresh resolve and are unchanged (77/77 tests,
354 lint errors).

Still open: `bun.lock` and `bun.lockb` remain alongside `package-lock.json`, so which package
manager is authoritative is still ambiguous. Deleting the bun lockfiles is a call for whoever owns
the build, not something to do silently. `gateway/ui` has no lockfile at all, so its CI job installs
unpinned.

### F9 — Medium: TypeScript strictness is fully disabled

`tsconfig.app.json:16-25`, `tsconfig.json:4-13`

`strict: false`, `strictNullChecks: false` and `noImplicitAny: false` are all set. `tsc --noEmit`
passing therefore says very little — null and undefined are assignable everywhere, which is precisely
the class of bug that shows up in the stream, frame and embedding paths. 324 of the 354 ESLint errors
are `no-explicit-any`, a symptom of the same setting.

Enabling `strictNullChecks` for `src/lib/` and `src/hooks/` first would cover the face-processing core
without a 38k-line migration.

**Status: fixed on this branch — and the recommendation above was wrong.** "Not realistic across 38k
lines" was an assumption I did not test. Measured, full `strict` produced **20 errors across 4
files**. The incremental, directory-by-directory migration was unnecessary; `strict: true` is now on
in both `tsconfig.json` and `tsconfig.app.json`, with none of the sub-option opt-outs that were
silently overriding it.

Note the original config was worse than it looked: `noImplicitAny: false` was set explicitly, which
overrides the `strict` umbrella, so even flipping `strict` on would not have enabled it. That is why
a naive `tsc --strict` run reports far fewer errors than the real total.

Of the 20, eighteen were implicit-`any` callback parameters flowing from three local components
typed `: any` — `ChannelCard` and `Field` in `AlertsSettings.tsx`, `ChannelSection` in
`WatchlistDialog.tsx`. Typing those three prop bags fixed all eighteen at once and removed three
`no-explicit-any` lint errors, so the lint baseline dropped 354 → 351.

The remaining two were real:

* `EventHistory.tsx:178` rendered `{event.metadata?.source && <p>…</p>}`, where `source` is
  `unknown`. A falsy-but-renderable value (`0`, `""`) would be rendered raw. Now a ternary.
* `useWebcamRecognition.ts:799` — see **F15** below. Strict mode found a latent logic bug.

`noUnusedLocals` and `noUnusedParameters` stay off deliberately: they are style rather than
soundness, and would fail the build on work-in-progress code.

Guarded by `src/test/tsconfig-strictness.test.ts`. The CI typecheck catches unsound *code* but not
someone switching the setting back off, which would leave the build green while removing the
checking. Verified three ways: reverting `strict: true` fails the guard; re-adding
`noImplicitAny: false` (the exact original hole) fails it; and unsound code now genuinely errors
(`'x' is possibly 'null'`), so the checking is real rather than nominal.

### F10 — Medium: `.env` is committed and not ignored

`.env` is tracked in git and `.gitignore` contains no rule for it. The three values currently in it
are all publishable Supabase identifiers, so nothing sensitive has leaked. The risk is structural:
the next contributor who adds a real key to the file it already exists for will commit it without a
warning. Add `.env` and `.env.*` to `.gitignore`, keep a checked-in `.env.example`, untrack the file.

**Status: fixed on this branch — but not the way this finding prescribed, because the prescription
was wrong.** Untracking `.env` was tested rather than assumed: with the file absent, `npm run build`
still *succeeds*, but **eight bundle chunks lose their Supabase configuration**, producing an
artifact that silently cannot reach the backend. CI and the Docker UI image both build from a clean
checkout, so both would have shipped that quietly.

The committed values are also genuinely public. The key decodes to `role: anon` — the publishable
key, designed to be inlined into the browser bundle and guarded by the row-level security this same
audit found solid across all 44 tables. Committing it is Vite's documented convention (`.env` for
shared non-secret config, `.env.local` for secrets), not a leak.

So the file stays tracked, and the *actual* risk this finding named — nothing stops someone adding a
real secret to the file that already exists for config — is made enforceable rather than left to
discipline, which is also all that ignoring the file would have achieved:

* `.gitignore` gains explicit `.env.local` and `.env.*.local` entries, so secrets have an obvious
  home that is never committed.
* `.env` gains a header stating the rule plainly.
* `src/test/env-files.test.ts` scans **every** `.env` file git tracks and fails on: a JWT whose role
  claim is anything but `anon` (pasting the service_role key in place of the anon key is the
  realistic version of this mistake — the two look nearly identical), values matching known secret
  formats (Stripe, AWS, GitHub, Slack, PEM private keys), variables named `*SECRET*`, `*PASSWORD*`,
  `*SERVICE_ROLE*`, `*PRIVATE*` or `*CREDENTIAL*` carrying a value, and any non-`VITE_` variable in
  the root `.env` — anything without that prefix is not read by the client build and has no reason
  to be there.

Verified by planting each mistake in turn — a forged `service_role` JWT, `sk_live_…`, an AWS key id,
a `ghp_` token, a `*_SECRET` variable, an SMTP password, and a bare `SUPABASE_SERVICE_ROLE_KEY` —
and confirming every one fails the suite, then that it goes green again once removed. The suite also
asserts it found at least one tracked `.env`, so it cannot pass vacuously.

### F11 — Medium: detected-face thumbnails never revoked during camera enrollment

`src/components/enrollment/CameraMethodPanel.tsx:479`

Each detection pass appends faces with `thumbnail: URL.createObjectURL(blob)` and the panel has no
`revokeObjectURL`. Unlike F5 the allocation is not in render, so it grows per detection rather than
per frame — but a long enrollment session accumulates every cropped face for the page's lifetime.
`YouTubeMethodPanel`, `ImageMethodPanel`, `WebcamCapturePanel` and `CreatePersonDialog` all revoke
correctly; this panel is the one that was missed.

**Status: fixed on this branch.** The panel now revokes on unmount (via a ref mirror, so the cleanup
sees the final list rather than the one captured when the effect first ran) and gained a
`clearFaces` control wired to `FaceTileGrid`'s already-supported `onClearAll`, which it simply never
passed — so until now there was no way at all to release accumulated faces short of navigating away.

Fixing it safely required untangling a second problem the finding did not name. `handleAddSelected`
passed its own `f.thumbnail` up to the parent, and `CreatePersonDialog.clearEnrollmentSet` revokes
whatever it is given — while this panel keeps rendering the same face in its own grid. One URL, two
owners: whichever side cleared first broke the other's thumbnails, and both would revoke it. Adding
revocation here without that fix would have turned a leak into a use-after-revoke. The panel now
mints a separate URL from the same blob for the parent, so each side owns and releases its own.

Covered by `src/test/object-url-lifecycle.test.ts`. These are source-level rather than behavioural:
driving this panel for real needs MediaPipe, a live MediaStream and a working canvas, none of which
jsdom provides. They assert the invariant that would have caught F11 — every enrollment component
that mints an object URL also releases one — plus the unmount cleanup, the clear control, and the
ownership split. Confirmed load-bearing: all four CameraMethodPanel assertions fail against the
previous code.

**Same hazard, not fixed:** `YouTubeMethodPanel` and `ImageMethodPanel` hand their own thumbnail URLs
to the parent in exactly the same way, so clearing either panel still breaks the parent's previews
and vice versa. They were left alone because they are outside F11 and the change is theirs to make
deliberately, but they carry the identical defect.

### F12 — Medium: the console ships as one 2.09 MB chunk with no code splitting

`src/App.tsx:17-41`, `vite.config.ts`

All 26 route components are statically imported, so every visitor downloads the MediaPipe
integration, Recharts, the admin console and all five locale bundles before the login form paints —
2,092 kB raw, 596 kB gzipped, over Vite's warning threshold. Converting routes to `React.lazy` is a
contained change.

**Status: fixed on this branch.** All 23 product routes are now `React.lazy`. The entry chunk went
from **2,191,815 bytes (596 kB gzip) to 938,180 (277 kB gzip)** — a 57% cut in what a visitor
downloads before anything paints.

`LoginPage` and `NotFound` stay eager on purpose: the first is the cold entry point for an
unauthenticated visitor, so a lazy chunk there is a wasted round trip, and the second is tiny. The
Suspense boundary sits *inside* `AppLayout`, so the sidebar and top bar stay put while a route chunk
downloads and only the content area swaps; a second boundary wraps the whole route tree for
`/onboarding`, which renders outside the layout.

`scripts/bundle-budget.mjs` guards it, wired into CI after the build. It budgets the entry chunk
specifically — lazily-loaded route chunks are the point, so total size is the wrong measure — with
10% headroom so ordinary feature work does not trip it. Verified by reintroducing exactly the
regression it exists to catch: making `Verification` a static import again pushed the entry chunk to
1,251 kB and the check failed with an actionable message, then passed once reverted.

**Left for a separate decision:** 160 kB of the remaining entry chunk is the five locale files, all
statically imported by `I18nContext`, though only one is ever used — roughly 132 kB is dead weight
per visitor. Loading them on demand is the largest remaining win, but it makes `t()` asynchronous on
first paint, so a non-English user either sees a flash of English or waits on a blocking load. That
is a visible UX trade rather than a pure optimisation, so it is not folded in here. The rest of the
chunk is genuinely app-wide: React, the router, supabase-js, Radix primitives and TanStack Query.
Recharts (377 kB) and framer-motion already split out on their own.

### F13 — Medium: two smaller hardening items

`supabase/functions/gateway-api/index.ts:457` — the release-publish token is compared with `!==`
against the full `Bearer ...` string, which is not constant-time. Practical risk over a network with
a high-entropy token is low, but a timing-safe compare is a one-line change on an endpoint that
controls what every gateway downloads as an update.

`src/lib/uuid.ts:20` — `fallbackUUID` drops to `Math.random()` when `crypto.getRandomValues` is
unavailable. That path only triggers on browsers without WebCrypto, but the same helper generates
identifiers used in enrollment; failing loudly would be safer than silently producing predictable IDs.

**Status: fixed on this branch.**

*Constant-time comparison.* `supabase/functions/_shared/timing-safe-equal.ts` hashes both inputs to
SHA-256 and compares the fixed 32-byte digests, so the loop length is independent of input length
and content. Measured over 20,000 iterations, a mismatch in the first byte and one in the last byte
differ by **2.5%** — flat.

The finding named only `gateway-api`, but `watchlist-api:167` had the identical defect on a
**higher-value secret**: `bearer === SERVICE_KEY`, guarding the service-role key. Fixing the publish
token while leaving the service-role comparison short-circuiting would have been illogical, so both
now use the shared helper.

The two sites parsed the `Authorization` header differently — `gateway-api` required the `Bearer`
scheme, `watchlist-api` stripped an optional prefix and accepted a bare token. Both semantics are
preserved exactly (`bearerToken` vs `stripBearerPrefix`): tightening header acceptance is a
different change from fixing the comparison, and combining them would risk an auth regression for
any client sending a bare token.

*UUID entropy.* `fallbackUUID` now throws rather than degrading to `Math.random()`. The reasoning in
the finding was slightly off: `crypto.randomUUID` requires a secure context but `getRandomValues`
does not, so the `Math.random()` branch was not "browsers without WebCrypto" — it was essentially
unreachable, which is exactly why silently degrading there was the wrong default. These ids become
enrollment image storage paths (`${tenantId}/${personId}/${safeUUID()}.jpg`), so predictable values
would make those paths guessable.

Covered by `src/test/hardening.test.ts` (19 cases). Confirmed load-bearing: restoring the
`Math.random()` fallback fails two of them. Lint dropped 351 → 349, since the rewrite removed two
`any` casts.

### F14 — Medium: no CI runs on pull requests

`.github/workflows/release.yml`

The repository has exactly one workflow, and it triggers only on `push` to `gateway-v*` tags and
`workflow_dispatch`. There is no `pull_request` trigger anywhere, so nothing runs on a PR: the 69
passing tests, the build, the typecheck and the lint are all manual-only. Confirmed against this
audit's own PR, which reports zero check runs.

Combined with F8 — `npm ci` failing on a clean checkout — the delivery pipeline has no gate at all
between a commit and `main`. A minimal `pull_request` workflow running `npm ci`, `npm run build`,
`tsc --noEmit` and `npm test` would catch both classes of regression, and would have caught F8 the
day it appeared.

**Status: fixed on this branch.** `.github/workflows/ci.yml` runs on `pull_request` and on pushes
to `main`, with `permissions: contents: read` and concurrency cancellation. Four jobs, covering
every component that has runnable checks:

| Job | Runs |
|-----|------|
| Web console | `npm ci`, `tsc --noEmit`, `npm test` (77), `npm run build`, lint ratchet |
| Camera gateway | `pytest gateway/tests` (52) against a new minimal `requirements-test.txt` |
| Gateway console | `tsc --noEmit` under `strict: true`, `npm run build` |
| Cloudflare relay | `npm ci`, `npm test` (8) |

That is 137 tests that previously ran only when somebody remembered to run them.

Lint could not simply be switched on: the backlog from F9 is 354 errors, so a plain `eslint .` would
fail every PR. `scripts/lint-ratchet.mjs` instead compares the count against a committed
`.eslint-baseline.json` and fails only when a change adds errors, naming the offending files. It
also reports when the count drops so the baseline can be lowered, which means the backlog can only
shrink. The ratchet was verified by introducing two deliberate `any` errors — it failed with exit 1
and listed them — and passing again once removed.

Each job was verified by running its exact command sequence against a clean checkout with no
pre-existing `node_modules`, and the gateway job against a fresh virtualenv holding only
`requirements-test.txt`.

### F15 — Medium: a dead comparison in the offline detection filter

`src/hooks/useWebcamRecognition.ts:796-812`

Found by enabling strict mode (F9), not by the original review pass. The offline branch read:

```ts
const matchedPersonId = bestMatch.personId;
detectionsRef.current = detectionsRef.current.filter(
  (det) => det.face.recognition || det.face.recognition?.personId === matchedPersonId
);
```

The second operand is only reachable when `recognition` is falsy, where `?.personId` is always
`undefined`; `personId` is typed `string`, so the comparison can never be true. The filter therefore
keeps every detection carrying a recognition and drops every one without, and `matchedPersonId` never
influences the result — which is presumably not why it was computed. TypeScript surfaced it by
narrowing that operand to `never`.

The obvious repair — add `!` and keep the comparison, so the filter keeps unrecognised faces plus
those matching the identified person — is wrong, and the code says so rather than anyone's memory:

* `LiveMatchesPanel` is what aggregates this list, and its loop opens with
  `const rec = det.face.recognition; if (!rec) continue;` (`LiveMatchesPanel.tsx:86`). It **already**
  skips entries without a recognition, so keeping them would change nothing there — while the
  `personId === matchedPersonId` half would drop every *other* identified person, emptying the panel
  in any scene with more than one face in it. The half that would have an effect is the half that
  breaks the feature.
* Pruning does not lose unknown faces. They are held separately in `unknownRecordsRef`, which the
  filter never touches and which the hook returns alongside `detectionsRef`.
* There is no earlier correct version to restore: the expression was born this way in `7911a7b`.

So the dead comparison is **removed rather than revived**. Behaviour is unchanged — the original
already evaluated to `Boolean(det.face.recognition)` — and the filter now lives in an exported
`pruneUnrecognizedDetections()` with its reasoning in a comment, so a future reader is not tempted to
"fix" it back into the multi-person bug.

**Status: fixed on this branch.** The dead comparison is gone from
`src/hooks/useWebcamRecognition.ts`, the filter is now the exported `pruneUnrecognizedDetections()`,
and the call site carries a comment explaining why the apparent repair is a regression.
`src/test/detection-prune.test.ts` adds 6 tests; the load-bearing one is `keeps every identified
person, not just the one just matched`, which is exactly what the `!`-repair would break. Verified by injecting that regression — 4 of the 6 tests fail — and confirming they pass
again once reverted.

## What holds up

Several things that commonly go wrong in a multi-tenant biometric system are done correctly here,
and are worth recording so they don't get refactored away.

- **Tenant isolation in Postgres.** All 44 tables have RLS enabled. The early wide-open
  `USING (true)` policies were systematically dropped and replaced in migration `20260308003752`
  with `tenant_id = get_user_tenant_id(auth.uid())`. The `USING (true)` policies that remain are on
  genuine reference tables — plans, tool registry, release manifest.
- **Edge function authorization.** Every function runs with `verify_jwt = false` and the service-role
  key, so RLS is bypassed and enforcement is manual — and the manual checks are there. Each
  tenant-scoped route in `verification-api` and `gateway-api` calls `enforceTenant` on the
  request-supplied `tenant_id` before touching data.
- **Stripe signature verification.** The webhook refuses to run without `STRIPE_WEBHOOK_SECRET`,
  requires the `stripe-signature` header, and verifies with `constructEventAsync` before parsing.
  Fails closed on every branch — separate from the F2 bug further down the handler.
- **No shell injection surface.** Every ffmpeg, ffprobe and netsh invocation across the gateway uses
  `create_subprocess_exec` or `subprocess.run` with an argument list. No `shell=True`, no
  `os.system`, no string interpolation into a command line anywhere in the Python tree.
- **No committed secrets.** A scan for private keys, live provider tokens and AWS identifiers across
  every source tree returns only mocks. The license signing key correctly lives outside the repo.
- **Relay token design.** The Cloudflare relay mints short-lived HS256 viewer tokens with an explicit
  expiry check, verifies Supabase users against `auth/v1/user` rather than embedding JWKS, and looks
  up gateway tokens by SHA-256 hash with a `revoked_at` check rather than storing them in the clear.

## Suggested sequence

F2 first — it is failing in production right now, the fix is a single method call, and there is a
deadline attached in the form of Stripe's endpoint-disable policy.

F1 is the largest exposure but needs a design decision: a shared pairing secret between console and
gateway, or binding to loopback and reaching the gateway only through the Cloudflare relay that
already exists.

F3 is a two-line change to `ProtectedRoute`, though it is worth settling first whether licensing
should be enforced server-side at the same time.

F5 and F8 are each contained, self-evident fixes worth folding into the same pass.
