## Watchlist Feature — Implementation Plan

Add a per-enrollment Watchlist with independent alert channels (Email, HTTP, WhatsApp), cooldown-based trigger logic, and full audit logging.

### 1. Database (migration)

Three new tenant-scoped tables with RLS:

- **`watchlist_items`** — `id`, `tenant_id`, `person_id` (→ persons), `enrollment_id` (nullable → enrollment_images), `created_by` (user_id), `status` (active|paused), `cooldown_seconds` (default 300), `last_alert_sent_at`, `notes`, `created_at`, `updated_at`. Unique (tenant_id, person_id, enrollment_id).
- **`watchlist_alert_channels`** — `id`, `watchlist_item_id`, `type` (email|http|whatsapp), `enabled`, `config` jsonb, `created_at`, `updated_at`.
- **`watchlist_alert_logs`** — `id`, `watchlist_item_id`, `channel_type`, `status` (success|failed), `request_payload` jsonb, `response_payload` jsonb, `error_message`, `created_at`.

RLS: tenant members can SELECT; admins/managers can INSERT/UPDATE/DELETE on their own tenant. Platform admins have full access. Logs are insert-only by service role + select by tenant.

Indexes on `(tenant_id, person_id)`, `(watchlist_item_id, created_at desc)`.

### 2. Backend — Edge Function `watchlist-api`

Single function with action router (`?action=...`) following the existing `verification-api` pattern. JWT verified in-code, `tenant_id` resolved from profile, all queries scoped.

Actions:
- `list` — items joined with person + channel summary + recent log count
- `create` — `{ person_id, enrollment_id?, cooldown_seconds?, channels[] }`
- `update` — item fields + replace channels array atomically
- `remove` — delete item (cascades channels/logs)
- `logs` — paginated logs for an item
- `trigger` — **internal**: called by verification pipeline when a recognized face matches a watched person; checks cooldown, dispatches enabled channels, writes logs, updates `last_alert_sent_at`. Accepts service-role auth or tenant-user auth.
- `test_channel` — send a one-off test (manual button in UI)

Dispatchers (in-function helpers):
- **Email**: uses existing Lovable Emails infra if a domain is configured; otherwise falls back to the `send-transactional-email` pattern. Templates support `{{person_name}}`, `{{camera}}`, `{{timestamp}}`, `{{confidence}}` token replacement (server-side sanitized — no HTML injection).
- **HTTP**: `fetch` with configurable method (GET/POST), timeout via `AbortController` (default 5s, max 30s), records status + truncated response body.
- **WhatsApp**: abstraction layer with a `provider` field in config (`twilio` | `meta_cloud` | `none`). Initial implementation supports Twilio (using existing pattern) and Meta Cloud API; if neither credential set, log a clear `provider_not_configured` failure rather than throwing.

Hook into existing recognition flow: extend `verification-api` (the place where high-confidence matches are recorded into `event_logs`) to also call the internal `watchlist-api?action=trigger` whenever the matched `person_id` has an active watchlist row.

### 3. Frontend

- **New page `src/pages/Watchlist.tsx`** at `/watchlist` — table/card hybrid (responsive). Columns: person, person ID, enrollment ID, status, created, channels (icon row), last alert, actions.
- **`src/components/watchlist/WatchlistDialog.tsx`** — create/edit modal with three collapsible channel sections (Email, HTTP, WhatsApp), each with enable toggle + fields. Zod validation for email, URL, phone (E.164), required template fields. Cooldown slider.
- **`src/components/watchlist/AlertLogsDrawer.tsx`** — paginated logs viewer per item.
- **"Add to Watchlist" button** on `src/pages/Enrollment.tsx` person detail / bulk toolbar.
- **Sidebar nav** — new entry in `coreNav` (`src/components/AppSidebar.tsx`) with `Eye` icon, menu key `watchlist`, permission `view_events` (reasonable default).
- **Route** registered in `src/App.tsx`.
- **i18n keys** — `nav.watchlist`, plus page strings, added to all 5 locale files (EN/JA/AR/ES/RU).
- **Hook `src/hooks/useWatchlist.ts`** — react-query wrappers over the edge function (list/create/update/remove/logs/test).

### 4. Reliability & security

- All input parsed with Zod server-side; templates escaped before rendering into HTML email.
- HTTP dispatcher: timeout, redirect-follow disabled, response body capped to 4KB in logs.
- Each action validates `watchlist_item.tenant_id === caller_tenant_id` before mutating.
- Cooldown enforced atomically: `UPDATE ... WHERE last_alert_sent_at IS NULL OR last_alert_sent_at < now() - interval` returning affected rows; only dispatch when row updated.
- Logs viewable per-tenant but never expose channel secrets (config redacted on read).

### 5. Out of scope / deferred

- WhatsApp provider credentials are NOT requested in this pass — abstraction is built and Twilio/Meta wiring stubs are in place; if the user wants live WhatsApp, they'll add the secret after.
- No realtime push for log updates (manual refresh / 30s react-query refetch).

### Files (created/edited)

- New: migration, `supabase/functions/watchlist-api/index.ts`, `src/pages/Watchlist.tsx`, `src/components/watchlist/{WatchlistDialog,AlertLogsDrawer,AddToWatchlistButton}.tsx`, `src/hooks/useWatchlist.ts`, `src/lib/watchlistTemplates.ts`
- Edited: `src/App.tsx`, `src/components/AppSidebar.tsx`, `src/pages/Enrollment.tsx`, `src/locales/{en,ja,ar,es,ru}.ts`, `supabase/functions/verification-api/index.ts` (trigger hook), `supabase/config.toml` (register new function)
