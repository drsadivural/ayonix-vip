# Infrastructure access

Who controls what, what is currently unreachable, and how to get it back.

Written because the code and the infrastructure running it have drifted apart:
this repository is fully under the team's control, but two of the accounts that
hold the live system are not. That is worth writing down rather than
rediscovering during an incident.

## What runs where

| Component | Where it runs | Deployed by | Reachable today |
|---|---|---|---|
| Web console | `frs.ayonix.com` | Originally Lovable; now `deploy.yml` → Cloudflare Pages | Serving **522** until the Cloudflare secrets are set — see below |
| Edge functions | Supabase project `uixndefeaygcalhomppw` | `deploy.yml` → `supabase functions deploy` | **No** — needs a Supabase access token |
| Postgres + RLS + storage | Same Supabase project | Migrations, applied by hand | **No** — same account |
| Relay Worker | Cloudflare `ayonix-relay-edge` | `deploy.yml` → `wrangler deploy` | **Yes**, once Cloudflare secrets are set |
| Camera gateway | Operator's Windows machine | `release.yml`, on a `gateway-v*` tag | Yes |
| Inference server | Operator's own hardware | `docker compose` on site | Yes — the operator's, not ours |

## What is blocked, and what it costs

**The Supabase project is the problem.** It holds the production database —
tenants, enrolled faces, subscription state — plus every edge function. Without
an account on it, the team cannot:

- deploy edge functions, so **the Stripe webhook fix cannot ship**;
- run or roll back a migration;
- read function logs when something fails in production;
- take or restore a backup;
- rotate the service-role key;
- respond to an incident touching stored biometric data.

The most concrete cost right now: `stripe-webhook` returns 500 on every call.
Stripe retries a failing endpoint for up to three days and then disables it.
Subscription state in the database drifts further from Stripe's for as long as
this continues, and the repair is a manual reconciliation that grows with the
delay.

Deployment is the visible symptom. Being unable to administer a production
database holding biometric records is the actual problem.

## Getting Supabase access back

The project was almost certainly created through Lovable's Supabase
integration, which connects a **Supabase account the team owns** rather than
creating one Lovable holds. So an account exists; the question is which email
it is under. Likely candidates, in order:

1. The address used to sign up for Lovable.
2. A company address — `admin@`, `dev@`, `it@ayonix.com`.
3. A former team member's address, if they did the original setup.

For each candidate, try a password reset at
<https://supabase.com/dashboard/sign-in> — the reset flow reveals whether an
account exists for that address without needing the password.

If none work, Supabase support can help, but they will want proof the project
is yours. Have this ready:

- Project ref: `uixndefeaygcalhomppw`
- Project URL: `https://uixndefeaygcalhomppw.supabase.co`
- Billing details — the card or invoice email on the subscription
- Domain control of `ayonix.com`, which the project's custom domain uses

### A message you can send

> Subject: Regaining owner access to Supabase project `uixndefeaygcalhomppw`
>
> We operate the production system backed by Supabase project
> `uixndefeaygcalhomppw` (`https://uixndefeaygcalhomppw.supabase.co`). The
> project was created through Lovable's Supabase integration, and nobody
> currently on the team can sign in to the account that owns it.
>
> This is blocking a production fix: our Stripe webhook handler is failing on
> every call and the corrected code cannot be deployed. It also leaves us
> unable to take backups, read function logs, or run migrations on a database
> holding customer data.
>
> We can demonstrate ownership through the billing details on the account and
> through DNS control of ayonix.com, which the project serves. Please advise on
> the fastest route to restoring owner access, or to transferring the project
> into an organisation we control.

## Once access is restored

1. Add `SUPABASE_ACCESS_TOKEN` (from
   <https://supabase.com/dashboard/account/tokens>) to repository secrets.
2. Run **Actions → Deploy → Run workflow**, target `supabase-functions`.
3. Reconcile Stripe: replay or manually apply the webhook events that failed
   while the handler was returning 500.

Then reduce the chance of a repeat:

- Move the project into a Supabase **organisation** with at least two owners,
  rather than leaving it on one personal account.
- Use a shared company address, not an individual's, for the owner account.
- Keep the Cloudflare account under the same discipline — it is currently the
  one place the team can still deploy to.

## Deploying the console without Supabase

Worth stating plainly, because it is not obvious: **the web console does not
need any Supabase credential to build or deploy.** The only Supabase values it
embeds are the project URL and the `anon` key, both public by design, both
already in the tracked `.env`, and both guarded by row-level security.

So the console can be published to Cloudflare Pages today, independently of the
Supabase situation. The new console also runs correctly against the *old*
deployed edge functions — the changes in those functions were internal
(constant-time comparison, an upsert) and added no routes, so there is no
frontend/backend version coupling to worry about.

This was checked against the live site rather than assumed. The deployed
bundle at `frs.ayonix.com` bakes in exactly the values a clean build from this
repository produces — the same Supabase URL, and the same relay Worker URL
(`ayonix-relay-edge.ayonix-official-account.workers.dev`, which the code falls
back to when `VITE_RELAY_WORKER_URL` is unset). So Lovable's build was not
supplying environment variables this repository lacks, and switching hosts does
not silently repoint the console at different infrastructure.

The same check also shows the live console is old: its entry bundle is ~2.1 MB,
the size before the route code-splitting in F12 cut it to ~938 kB.

### Where this stands

The Pages project and the domain are done. Only the credentials are missing.

| Step | State |
|---|---|
| Pages project `ayonix-frs-console` created | Done |
| `frs.ayonix.com` attached to it | Done |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` in repository secrets | **Missing** |
| Anything ever published into the project | **Nothing** |

Until that last row changes, `frs.ayonix.com` returns **Cloudflare error 522**.
The code normally means "the origin timed out", which sends people hunting
through DNS. Here it means something simpler: the domain is attached to a Pages
project nothing has ever been published into, so the edge has nothing to serve
— and the old Lovable origin is gone, so nothing answers in its place either.

What establishes that reading over a DNS fault:

- `ayonix-frs-console.pages.dev` returns the same 522. A Pages project that
  does not exist gets no DNS record at all, so the project is real — and the
  custom domain and the project's own hostname failing identically means they
  resolve to the same empty project.
- `frs.ayonix.com/cdn-cgi/trace` answers normally, so the edge holds the
  hostname and DNS is fine.
- `ayonix.com` serves 200, so the zone is healthy; only this one hostname is
  affected.

To finish it:

1. Create an API token at <https://dash.cloudflare.com/profile/api-tokens>
   with **Account → Cloudflare Pages → Edit**. Add the **Edit Cloudflare
   Workers** template too if the same token should also deploy the relay.
2. Copy the **Account ID** from the sidebar of any domain's overview page in
   the Cloudflare dashboard.
3. Add both under **Settings → Secrets and variables → Actions**, named
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
4. Run **Actions → Deploy → Run workflow**, target `web-console`.

The run checks its own work. It reads the production branch from the Cloudflare
API rather than assuming `main` — publishing under the wrong branch name makes
a preview on a hashed URL and leaves the custom domain untouched — and after
publishing it fetches `frs.ayonix.com` and fails if the live page is not
serving the bundle it just built. A green run therefore means the site is up,
which is the one thing the previous version could not tell you.
