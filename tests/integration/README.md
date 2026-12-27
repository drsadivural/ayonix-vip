# Integration tests

These run against the real database, sign-in service and API, in the same
container images a server runs (deploy/tencent/compose.yml), with every
migration applied. Nothing is mocked.

```bash
npm run stack:up          # needs Docker; applies supabase/migrations
npm run test:integration
npm run stack:down        # removes the containers and their data
```

After changing a migration that was already applied, `npm run stack:down`
and `npm run stack:up` rebuild the database from nothing.

## The notification sender, end to end

`notify-e2e.itest.ts` drives the real `notify-dispatch` function in the
functions runtime. It is skipped unless that runtime is running and
`DEV_STACK_FUNCTIONS_URL` gives its address **as the database's container
sees it** (`DEV_STACK_FUNCTIONS_LOCAL_URL`: as this machine sees it, when
that differs). The runtime needs `SUPABASE_URL` pointing at one address that
serves `/rest/v1` (`node scripts/dev-stack/gateway.mjs 54330`), the keys from
`.dev-stack/stack.env`, and `FUNCTIONS_SKIP_JWT=notify-dispatch`.
