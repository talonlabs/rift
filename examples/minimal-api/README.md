# minimal-api — API-only starter example

Small self-contained RIFT project for the API path: one OpenAPI health
endpoint, one capability, one API recipe, one scenario, and one
business-state assertion. Use this when you want the Phase 4 API loop
without the larger `examples/demo-shop` fixture.

Credentials are secret references only. The recipe reads
`RIFT_SECRET_MINIMAL_API_TOKEN` through `{{secret:minimal-api-token}}`.
The committed recipe lifecycle is `TESTED` so `rift compile` can emit a
plan. That label is example knowledge for this fixture; it is **not** a
real-environment verification of a production API.

## Offline checks (no network, no credentials)

From the repository root, after `pnpm build`:

```bash
node apps/cli/dist/main.js validate examples/minimal-api
node apps/cli/dist/main.js api check --project examples/minimal-api
node apps/cli/dist/main.js compile --check --project examples/minimal-api
```

These commands validate schema and cross-references, match the recipe
endpoint to `api/openapi.yaml`, and confirm the committed plan in
`generated/` still reproduces. They do not call the health endpoint.

## Optional local regression (loopback stub only)

`stub.mjs` is a tiny local HTTP server. A passing regression against it is
**local** evidence, not a real third-party API result.

```bash
node examples/minimal-api/stub.mjs 4180 &
export RIFT_SECRET_MINIMAL_API_TOKEN=local-stub-token
node apps/cli/dist/main.js regression service.health_check --project examples/minimal-api
```

The stub ignores the authorization header and returns `{"status":"ready"}`.
Stop the stub when you are done. Real deployments and real authentication
remain unverified.

See [Phase 4 — API & data infrastructure](../../docs/guides/phase4-api-data.md).
