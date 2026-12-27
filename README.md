# Ayonix FRS

A visual intelligence and security platform: face recognition from cameras and
edge devices, with a console for live monitoring, alerts, investigation,
incidents and administration.

Production console: https://frs.ayonix.com

## What is in this repository

| Path | What |
|---|---|
| `src/` | The web console (React, Vite, TypeScript, Tailwind, shadcn). Five languages. |
| `supabase/migrations/` | The database: tables, row-level security, functions. |
| `supabase/functions/` | Edge functions: licence service, gateway API, verification, notification sender. |
| `inference-server/` | The recognition service (FastAPI). |
| `gateway/` | The camera gateway that runs beside the cameras (Windows and Linux). |
| `deploy/tencent/` | Everything to run the whole system on one server. |
| `scripts/dev-stack/` | A local copy of the server side for development and tests. |
| `tests/integration/` | Tests against the real database, sign-in and API. |

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts and how they fit.
- [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md): each module, its state and the evidence.
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md): order of work and why.
- [DECISIONS.md](DECISIONS.md): choices made and their cost.
- [SECURITY.md](SECURITY.md): controls, review, known gaps.
- [DEPLOYMENT.md](DEPLOYMENT.md): upgrade, backup, rollback. First install: [deploy/tencent/README.md](deploy/tencent/README.md).
- [TEST_REPORT.md](TEST_REPORT.md): what was run and the results.
- [CHANGELOG.md](CHANGELOG.md): what changed.
- [docs/LICENSE_EDITIONS.md](docs/LICENSE_EDITIONS.md): Standard, Professional, Enterprise.

## Develop

Needs Node.js 20 or later. For the local server side, Docker.

```bash
npm install
npm run dev                 # console against the address in .env
```

Against a local server side, with nothing mocked:

```bash
scripts/dev-stack/stack.sh up          # database, sign-in, API, storage; applies all migrations
scripts/dev-stack/stack.sh functions   # edge functions
scripts/dev-stack/console.sh           # console on http://127.0.0.1:5180
```

## Test

```bash
npm test                    # console unit tests
npm run test:integration    # database, policies and functions, on the local stack
npx tsc --noEmit -p tsconfig.app.json
npm run lint
npm run build
python -m pytest gateway/tests -q -c gateway/tests/pytest.ini
(cd inference-server && python -m pytest tests -q -c tests/pytest.ini)
```

## Settings

`.env` holds only public, build-time values and is committed on purpose.
Secrets never go in a tracked file; see [.env.example](.env.example) and
[SECURITY.md](SECURITY.md).

## Deploy

See [DEPLOYMENT.md](DEPLOYMENT.md). Back up before every upgrade.
