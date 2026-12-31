# Real-web E2E demo harness

`scripts/demo-real-web.mjs` walks the full RIFT loop against a multi-card
checkout workflow:

1. deterministic login reuse
2. AI exploration of the `checkout.complete` gap
3. candidate hash confirmation
4. independent G1–G6 verification (`llmCalls: 0`)
5. compile
6. N consecutive zero-LLM regressions

The default target is the local fixture in
`tests/fixtures/catalog-checkout/`. Product cards repeat `Add to cart`;
exploration auto-anchors a named product title through `scope_semantic`
and still fails closed when the card is unnamed.

The official runners stay `agent-browser` (Web), `agent-device` (Mobile),
and built-in HTTP/OpenAPI (API). This harness does not add Playwright.

## Real mode

Requires a built CLI, real `agent-browser` + Chrome, and an
OpenAI-compatible key:

```bash
pnpm build
export RIFT_LLM_API_KEY=...          # or AMD_RADEON_API_KEY
# optional overrides:
# export RIFT_LLM_BASE_URL=https://developer.amd.com.cn/radeon/api/v1
# export RIFT_LLM_MODEL=DeepSeek-V4.1-Flash
node scripts/demo-real-web.mjs --mode real --out /tmp/rift-real-demo
```

When `RIFT_LLM_API_KEY` or `AMD_RADEON_API_KEY` is set and no base URL /
model override is provided, the harness defaults to
`https://developer.amd.com.cn/radeon/api/v1` and `DeepSeek-V4.1-Flash`.
The key is read from the environment and never written to the report.

The harness writes `real-demo-report.json` and `real-demo-report.md`.
The Markdown summary contrasts exploration tokens/latency with
regression `llmCalls: 0`. Real mode reads exploration `llmCalls` from
the candidate `exploration.used.provider_calls` field, fails closed
when that count is missing or zero, and requires the generated
checkout flow to continue past the Products page into cart/checkout
steps. Evidence extraction ignores hidden DOM text, so a thank-you
heading that is still `[hidden]` cannot satisfy `order.completed`.

Demo-only confirmation of the candidate hash is labeled in the log.
A real project still requires a human `rift explore --confirm`.

## Fixture mode

```bash
node scripts/demo-real-web.mjs --mode fixture --out /tmp/rift-real-demo-fixture
```

Fixture mode checks project wiring and report emission. It is not
real-provider or real-browser evidence.

## Honest scope

A green real-mode run is evidence for that browser, model, and fixture
at that moment. Default CI stays fake and deterministic. G1 uniqueness,
G4 dynamic-value rejection, and G6 business-state assertions remain
fail-closed.
