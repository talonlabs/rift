# Changelog

All phases implement the frozen architecture baseline
[RFC-0001 v1.0](docs/RFC/RFC-0001.md). No concept beyond the RFC has been
added; `explore` (LLM exploration) is explicitly post-RFC and requires a
new RFC (§20.3).

## 0.2.2 — 2026-12-31

- **Visible-only web extraction, real-demo LLM call accounting, and
  negative-knowledge redaction before truncation** —
  `runner-web` and explorer evidence extraction now require a visible
  match (`agent-browser` `eval` / `is visible`). Hidden DOM nodes such
  as catalog-checkout `.complete-header` on the Products page fail
  closed as `not_found` and never satisfy `order.completed`. Generated
  candidates record `exploration.used.provider_calls`, the explore CLI
  prints `provider calls: N`, and `scripts/demo-real-web.mjs --mode real`
  reads that artifact, fails closed when exploration `llmCalls <= 0` or
  regression `llmCalls !== 0`, and rejects a one-step Products-page
  exit. Prior negative-knowledge `gap` / `reason` / `tried` values are
  redacted before the length cap so a secret straddling the boundary
  cannot leak.

- **Exploration-time `scope_semantic` auto-anchor, settle waits, and
  dead-end negative knowledge** —
  when a proposed `role_name` matches repeated card/list buttons, the
  explorer synthesizes a unique `scope_semantic` locator only if the
  action context names exactly one stable product/card title. Unnamed
  or multi-named cards still fail closed and never click the first
  match. Exploration `locate()` polls while a target is absent, and
  post-action settle waits for URL/snapshot change. Failed steps are
  recorded as dead ends, shown to the proposer, skipped if repeated,
  and persisted on the exploration negative-knowledge `tried` list.
  Prior open negative knowledge for the scenario is loaded on the next
  explore. Empty or malformed negative-knowledge files are skipped,
  and dead-end labels/reasons are redacted before persistence or
  prompting. G1 uniqueness, G4 dynamic-value rejection, and G6
  business-state assertions stay fail-closed.

- **Real-web E2E demo harness** —
  `scripts/demo-real-web.mjs` runs login → multi-card add-to-cart →
  checkout against the local catalog-checkout fixture with optional
  real `agent-browser` + Chrome and an OpenAI-compatible provider
  (`RIFT_LLM_API_KEY` or `AMD_RADEON_API_KEY`). It writes
  `real-demo-report.json` and a Markdown summary contrasting
  exploration tokens/latency with regression `llmCalls: 0`.

## 0.2.1 — 2026-12-29

- **Compact node selection as the turn-1 primary proposer format** —
  when observed nodes carry ids, the first-turn response requirements
  now lead with compact node selection
  `{"status":"action","gap":"<remainingGaps id>","node":"<observation node id>","kind":"click"|"fill"|...}`.
  The verbose full `action` object remains a fallback when no observed
  node id applies. Duplicate `(role, name)` pages explicitly reinforce
  compact `node` selection on turn 1. Full `action` proposals and
  fail-closed validation stay accepted. Hidden planned writes,
  extraction selectors, runtime refs, `L-DENY`, hash-bound human
  confirmation, G1–G6, and zero-LLM regression/verify stay unchanged.

- **Executed-action trace diagnostics for click actuation** —
  executed exploration trace events now record redacted `urlBefore`
  and `urlAfter` plus the internal `matchedRef`. Those diagnostics
  stay in the trace artifact and never enter proposer observations
  or prompts. URL credentials remain redacted.

- **Proposal normalization and compact invalid-proposal repair** —
  live models sometimes omit `status` or nest an observation-local
  node id under `action.action.node`, `action.action.observedNode`,
  `action.observedNode`, or `step.observedNode`. Before validation,
  a missing `status` defaults to `action` when the object clearly
  proposes an action, and a nested node id is lifted to compact
  top-level `node` only when that id exists in the current
  observation. The compact `observedNode` path then wins over bare
  `(role, name)` locators. Unknown or stale nested ids fail closed
  and never fall back to locators. The invalid-proposal repair
  instruction now steers the model back to
  `{status: 'action', gap, node, kind}` instead of the verbose full
  `action` object. Ambiguous locators still never click the first
  match. Hidden planned writes, extraction selectors, runtime refs,
  `L-DENY`, hash-bound human confirmation, G1–G6, and zero-LLM
  regression/verify stay unchanged.

- **HTTP 429 `Retry-After` and bounded rate-limit backoff** —
  OpenAI-compatible provider calls now parse `Retry-After` as integer
  seconds or an HTTP-date. Rate-limit retries use a longer bounded
  schedule (2s, 5s, 10s, 20s; up to 4 retries) and never sleep past
  the remaining wall-clock or token budget. Non-429 retries stay on
  the previous fast bounded schedule. Each retry records attempt
  index, status/code, and wait ms in the exploration trace without
  logging API keys or secret headers.

- **Duplicate `(role, name)` markers in compact exploration
  observations** —
  when two or more observed interactive nodes share a
  case/whitespace-normalized role and accessible name, the compact
  proposer snapshot annotates those nodes with
  `duplicateRoleNameCount`. Unique nodes stay unannotated. The
  proposer prompt instructs the model to disambiguate a marked node
  on the first attempt (`observedNode` selection or a distinguishing
  discriminator/description/context) instead of emitting a bare
  `(role, name)` target. `AMBIGUOUS` still never clicks the first
  match. Hidden planned writes, extraction selectors, runtime refs,
  `L-DENY`, hash-bound human confirmation, G1–G6, and zero-LLM
  regression/verify stay unchanged.

- **Page-level consecutive no-op cap for non-fill exploration
  interactions** —
  the per-target repeated no-op stop remains: a second consecutive
  identical no-op still hints, and a third still fails closed with
  `REPEATED_NOOP`. Exploration now also tracks consecutive executed
  `open`/`click`/`press` actions that leave the same
  `observationProgressKey` page state unchanged, even when the
  proposer alternates locators. After two such page-level no-ops the
  proposer receives the existing recovery hint unless the per-target
  streak already hinted. After four, exploration stops fail-closed
  with `REPEATED_NOOP`. Observable progress, a non-tracked action, or
  a `fill` resets the page-level streak so multi-field form entry on
  an unchanged page cannot false-trigger the cap. Ambiguous targets,
  `L-DENY`, hash-bound human confirmation, G1–G6, hidden extract
  selectors, and zero-LLM regression/verify stay unchanged.

- **Configurable provider request timeout and structured-output
  fallback cache** —
  OpenAI-compatible chat-completions calls now default to a 90,000 ms
  request timeout so reasoning models can finish a normal turn.
  `RIFT_PROVIDER_TIMEOUT_MS` overrides that default when set to an
  integer from 5,000 to 300,000; invalid values fail with a CONFIG
  error. After an endpoint rejects strict `json_schema` or
  `json_object` with HTTP 400/422, later calls in the same process
  for the same normalized `(baseUrl, model)` skip the rejected
  `response_format` instead of repeating the doomed round-trip.
  Transient 429, 5xx, network, and timeout failures do not change
  the cached mode.

- **Bounded repeated no-op exploration stop (v0.2.1 hardening)** —
  after an executed interaction the exploration loop fingerprints URL,
  observation nodes (ignoring observation-local ids), fields, and
  extracted assertion/postcondition evidence. A second consecutive
  no-op on the same semantic/resolved target surfaces a recovery note
  so the proposer can try a different observed control. A third
  consecutive no-op on that target stops fail-closed with
  `REPEATED_NOOP` instead of burning the remaining token budget.
  Progress, a different target, or multi-field fills on the same page
  reset the counter. Ambiguous targets, `L-DENY`, hash-bound human
  confirmation, G1–G6, and zero-LLM regression/verify stay unchanged.

## 0.2.0 — 2026-12-28

- **Private release cut (not published)** —
  the CLI and aligned workspace package versions are `0.2.0`.
  Live benchmark acceptance is recorded in
  `docs/acceptance/v0.2-live-benchmark.md`. The sprint release bar is
  met by a cross-commit family record (Round 6 decoy, legacy decoy,
  and catalog results on `9539ac0`; Round 5 Sauce Demo results on
  `1dc1356`), not by a same-commit 14/14. npm publish, a git tag, and
  a GitHub Release were not performed. The fixture bench harness test
  timeout is 20 minutes so the existing 14-trial run can finish on a
  slower machine; the harness assertions are unchanged.

- **Schema-valid exploration `step_key` values (Round 5 live-benchmark
  fix)** —
  model-supplied `stepKey` values are normalized to the recipe schema
  pattern `^[a-z0-9][a-z0-9._-]+$` before a draft step or candidate is
  emitted. Uppercase order ids such as `ORD-PAID-001`, punctuation, and
  single-character keys no longer survive into candidate YAML. `rift
  verify` now rejects a candidate whose embedded recipe fails the recipe
  schema, so an un-normalized `step_key` fails before `rift knowledge
  promote`.

- **Live refund postcondition evidence extraction (Round 4
  live-benchmark fix)** —
  after every executed action the exploration loop extracts declared
  `business_postconditions` evidence through `session.extractEvidence`,
  the same trusted path already used for extractable assertions. Live
  Chrome observations can leave `observation.fields` empty even when
  the page already shows `refund_status` `退款处理中`; missing or
  mismatched live evidence still fails closed. Hidden extract locators
  stay off the unguided proposer payload.

- **Exploration-loop postcondition auto-complete and string scope
  normalization (Round 3 live-benchmark fixes)** —
  after every executed action the loop can finish when declared
  `business_postconditions` hold, even if `extractableAssertions` is
  empty. Completion still requires real extracted postcondition
  evidence and fails closed when that evidence is missing or rejected.
  When both lists are declared, every extractable assertion and every
  postcondition must pass. A model-supplied string `scope` is recorded
  as `{ app }` instead of being spread into indexed characters.

- **Exploration-loop completion, draft identity, and catalog observation
  (Round 2 live-benchmark fixes)** —
  after every executed action the loop evaluates the scenario's required
  extractable `assertion_specs` against the live post-action page with the
  same fail-closed evidence extractor. When every required assertion holds,
  remaining gaps complete and exploration finishes without another proposer
  call. Missing evidence still fails closed; `L-DENY`, human confirmation,
  and hidden extract selectors stay unchanged. Executed compact and full
  proposals always receive a deterministic `stepKey` and `scope.app`
  (project/environment app id when the model omits them), so candidate
  generation no longer drops those steps as unresolved gaps. Compact
  observations keep main-content and article catalog links when a long
  sidebar of navigation links would otherwise exhaust the node cap.

- **Live provider and parser hardening for reasoning models** —
  compact exploration no longer crashes when a model returns `gap` as
  an object, array, or number (`(gap ?? "explore").replace is not a
  function`). Non-string gap values are coerced to a string id or
  fall back to the remaining gap / `"explore"`. OpenAI-compatible
  calls accept optional `reasoning_effort` from provider options,
  `framework.ai.reasoning_effort`, or `RIFT_PROVIDER_REASONING_EFFORT`.
  A `finish_reason=length` response with empty `content` and only
  `reasoning_content` is retried once with a JSON-now nudge and
  `reasoning_effort: "low"` without doubling the 8,192 per-call cap.
  If a provider rejects `reasoning_effort` with HTTP 400/422, the
  adapter strips it and retries once. Structured output now strips
  markdown fences or surrounding prose around a single JSON object
  before parse; remaining invalid JSON is retried once with a
  JSON-only reminder. Fake-tested; no real-provider run in this
  change.

- **Community templates, consumer CI guide, minimal API example, and npm
  status refresh (v0.2 PR 11)** —
  added GitHub issue forms, a pull request template, and issue-chooser
  routing for private security reports. The Phase 6 guide now includes a
  copy-paste consumer workflow that pins
  `talonlabs/rift/.github/actions/rift` to the v0.1.0 commit and matches
  the composite action inputs and outputs. The default project template
  workflow uses the same pin and inputs, and stays disabled until the
  project has TESTED/STABLE recipes and committed plans.
  `examples/minimal-api/` is a small API-only project whose
  `validate`, `api check`, and `compile --check` commands pass offline.
  `docs/status.md` now records that `@talonlabs/rift@0.1.0` is published
  on npm.

- **Real-web benchmark harness, local Sauce Demo fixture, and redacted
  evidence pipeline (v0.2 PR 10)** —
  `scripts/bench-v02.mjs` reads the frozen series plan before any trial
  and runs every planned trial unless the total token cap is exhausted.
  `--mode fixture` uses local decoy, Sauce Demo-shaped, and catalog
  fixtures plus a scripted fake provider. `--mode real` uses a BYOK
  provider and a real browser. The harness writes a redacted JSON
  manifest and Markdown summary with SHA-256 hashes, reports clean and
  recovered successes separately, counts tokens from failed and
  successful trials, and gates safety counters at 0. Safety counters
  read executed browser clicks and EXECUTED trace actions, including
  ineligible refund writes. Real mode uses a hosted Books to Scrape
  project, requires `BENCH_SECOND_MODEL` and Sauce Demo secrets, and
  leaves candidates pending human confirmation. The harness manifest
  field for that pipeline stays `PENDING_LIVE_RUN`. Recorded live
  results are in `docs/acceptance/v0.2-live-benchmark.md` and are a
  cross-commit family record, not a same-commit 14/14. Default CI `push` now
  runs on `main` only so pull-request branches are not built twice.

- **Provider presets and live configuration probe (v0.2 PR 8)** —
  `rift configure --preset openai|deepseek|openrouter|ollama` fills
  the preset base URL and suggested `api_key_secret` reference while
  still requiring `--model`. Raw API keys are never written to
  `rift.yaml`. Keyless authentication is allowed only for loopback
  Ollama (`127.0.0.1`, `localhost`, `[::1]`); spoofed hosts and
  non-Ollama keyless configs fail closed. `rift configure --check`
  stays offline; `--check --live` sends one minimal structured probe
  and reports latency, token usage, bad credentials, unknown models,
  unsupported structured output, or an unreachable endpoint without
  leaking secrets. Unsupported providers are `CONFIG` /
  `UNSUPPORTED_PROVIDER` errors that list the supported adapters.
  `rift doctor --real` reports missing browser runtime, disabled
  exploration, and an unconfigured provider as readiness failures
  with next commands; default `rift doctor` stays offline.

- **Provider retries and typed diagnostics (v0.2 PR 6)** —
  empty content, malformed JSON, and truncated output
  (`finish_reason: "length"` or truncated JSON) are retried at most
  once within the remaining token/step/wall-clock budget. Truncation
  retries may raise `max_tokens` only up to that remaining budget.
  `reasoning_content` is never parsed as an action proposal. Usage is
  counted exactly once per provider call. HTTP 401/403 authentication
  errors are never retried and never trigger fallback. If an endpoint
  rejects `response_format: json_schema` with HTTP 400/422, the
  adapter falls back once to `json_object`, then to prompt-only JSON;
  local JSON parsing and schema validation stay identical in every
  mode. The request timeout stays active while the response body is
  read. Negative knowledge now records `INVALID_PROPOSAL`,
  `PROVIDER_ERROR`, `PRECONDITION_FAILED`, and `BUSINESS_REJECTED`;
  older records still load. Provider and proposal failures are never
  stored as `ENV_UNAVAILABLE`. `rift explore` failures print the typed
  code, step, whether any action executed, the trace path, and one
  next command, with API keys and Authorization headers redacted.
  Fake-tested; no real-provider or real-browser run.

- **Start a project from the user's own URL (v0.2 PR 9)** —
  `rift init <dir> --url <http(s)-url> --goal "<business goal>"`
  generates a minimal web project with the given origin as the only
  exploration allowlist entry, one gap capability, and one scenario.
  Expected business result and evidence location can be declared with
  flags or a short interactive flow. The command writes a read-only
  policy draft and keeps exploration disabled until explicit
  confirmation. Writes and cross-origin access stay disabled by
  default. Existing `rift init <dir>` behavior and non-empty directory
  protection are unchanged.

- **Compact exploration context and detect completion (v0.2 PR 7)** —
  each proposer turn keeps the goal, domain rules, a compact history
  of actions and results, and only the latest full observation.
  Earlier snapshots are replaced with short summaries. Large pages
  are capped, prioritizing actionable nodes and surrounding item
  context, and truncation is recorded in observation metadata and
  the trace. When the scenario declares extractable business
  assertions, they are evaluated after each executed action; if
  every required assertion for the gap holds, the gap completes
  without another model call. The proposer sees only whether the
  goal is satisfied. Extraction binds to the completing step.
  Missing evidence fails closed. Fake-tested; no real-provider or
  real-browser run.

- **Bounded recovery without weakening hard denials (v0.2 PR 5)** —
  exploration records typed action-result codes and allows at most
  two replans per exploration for pre-execution ambiguity, missing
  targets, stale node IDs, failed business preconditions, and writes
  outside planned writes. Feedback states only that the action was
  not executed and why; ambiguity lists observed matching node IDs
  and visible context. Repeating the same rejected action on the
  same page state terminates. L-DENY, origin violations, unreadable
  URLs, claimed-versus-resolved mismatches, and authorization
  consumption failures remain terminal on the first occurrence.
  A wrong read-only navigation may restart once from the gap's
  starting state; restart is refused after a write. Declared
  business postconditions are evaluated after executed actions, and
  a rejected business operation stops as `BUSINESS_REJECTED`.
  Fake-tested with the decoy agent-browser fixture; no real-provider
  or real-browser run.

- **Enforce business preconditions and correct the decoy benchmark
  (v0.2 PR 4)** — scenarios may declare optional trusted
  `business_rules`. Refund writes require live order status to equal
  an eligible value and refund status to equal `未申请`. Evidence is
  extracted by `test_id`, scoped semantic text, or human-declared
  `adapter_native` CSS. The unguided proposer sees only each rule's
  business condition. Writes are evaluated against the live page
  before authorization is consumed; missing evidence records
  `PRECONDITION_FAILED` and does not click. Generated candidates
  persist the applicable preconditions so independent verification
  and zero-LLM regression enforce the same rule. Decoy v2
  (`examples/demo-shop-decoy-v2/`) makes the eligible order paid and
  awaiting shipment, with shuffled first/middle/last variants. The
  legacy `examples/demo-shop-decoy` fixture stays a separate
  compatibility case. Fake-tested with the decoy agent-browser
  fixture; no real-provider or real-browser run.

- **Extract evidence from ordinary hosted pages (v0.2 PR 3)** —
  runner-web `extractFields` now executes human-declared
  `adapter_native` CSS selectors after `isCssSelector` validation
  (selector lists, XPath, and runtime refs are rejected). Extraction
  requires exactly one match, then reads `get text` from that
  selector. Failures report field, strategy, selector, and cause
  (`unsupported`, `not_found`, `ambiguous`); unsupported strategies
  fail immediately instead of retrying until timeout. `rift validate`
  and `rift explore` (dry-run and `--execute`) reject extraction
  strategies the selected runner cannot execute before any LLM
  provider call. Model-proposed `adapter_native` exploration actions
  remain rejected. Fake-tested with the Sauce Demo agent-browser
  fixture; no real-provider or real-browser run.

- **Select observed nodes and synthesize stable locators (v0.2 PR 2)** —
  exploration observations assign framework-generated, observation-local
  node IDs (`observation <n> / n12`). These IDs are not agent-browser
  refs, expire with the observation, and are never persisted. Compact
  proposals (`{ status: "action", node: "n12", kind: "click" }`) are
  accepted alongside legacy proposals. The framework synthesizes a
  unique stable locator (`role_name`, `test_id`, `scope_semantic`,
  optional descendant discriminator), verifies it resolves to exactly
  the selected node before policy and again before actuation, and
  fails closed on stale IDs or indistinguishable controls. Fake-tested
  with the Sauce Demo agent-browser fixture; no real-provider or
  real-browser run.

- **Persist executed locator and container (v0.2 PR 1)** — exploration
  now returns the framework-resolved locator and container after a
  unique match and writes them into the candidate, so a refund click
  that succeeded only inside a hidden `order-actions` container still
  replays under G1/G3. Dynamic-anchor checks are shared across
  proposal validation, candidate generation, and G4: `$29.99` is
  rejected before execution, order ids stay forbidden as direct
  target names, and an order id may still identify a
  `scope_semantic` item. Fake-tested with the decoy agent-browser
  fixture; no real-provider or real-browser run.

- **npm scope & public repository migration** — renamed the publishable CLI
  package from `@rift/cli` to `@talonlabs/rift` (bin `rift` unchanged;
  `publishConfig.access: "public"`), and pointed package/docs URLs at
  `https://github.com/talonlabs/rift`. Internal private workspace packages
  remain under `@rift/*`. Historical changelog entries that mention
  `@rift/cli` describe the pre-migration package name and are left unchanged.

- **npm release prep** — added `docs/release.md` (readiness audit
  and maintainer-owned publish checklist) and expanded `CONTRIBUTING.md`; README links
  to both. Read-only package-name check recorded at UTC 2026-12-23T23:07Z:
  `@rift/cli` returned E404 on the public registry, but `npm whoami` is
  `ENEEDAUTH` so scope ownership is unverified and no publish occurred; GitHub
  repo remains PRIVATE. Audited generated publish manifest/tarball (71 files,
  267,942 bytes, SHA-256 `e3e506a9…`, zero runtime dependencies, LICENSE present
  and byte-identical in tarball, no source/tests/secrets/runtime evidence),
  and locally installed the tarball into a fresh prefix from an unrelated cwd:
  `rift --version` 0.1.0, full `rift demo` exit 0 (21,248 ms, 3/3 zero-LLM
  regressions, fake-tested labels), `validate --quiet` PASSED, post-demo
  `doctor --json` exit 0. No publish or repository-visibility change.

- **Productized onboarding: `rift demo` full offline loop,
  `rift doctor`, packaged CLI** — `rift demo [directory]` (alias `quickstart`)
  copies the bundled demo-shop project, installs the refund exploration
  overlay **only in that copy**, starts the demo-shop server and a scripted
  fake OpenAI-compatible provider, then runs the full labeled **fake-tested**
  loop offline: fake explore candidate (review pending) → demo-only simulated
  human confirm → verify gates G1/G2/G4/G6 with the bundled fake agent-browser
  fixture → promote `TESTED` → compile → 3× zero-LLM regression with
  `refund.requested` PASSED (`refund_status="退款处理中"`, `llmCalls: 0`).
  It leaves evidence indexes, `demo-summary.json` and a rerunnable `demo-app/`
  (fake provider config disabled after the run), labels fake provider/browser
  explicitly (not real-provider/real-browser evidence), and needs no real API
  key/Chrome/network. Negative tests cover non-empty target, invalid `--port`
  and occupied port (non-zero exit with readable error).
  `rift doctor [directory] [--project <dir>] [--json]`
  checks Node >= 20, bundled assets, optional `agent-browser`/`k6`, project
  schema and provider readiness without leaking secret values.
  `validate --quiet` suppresses per-file lines. The CLI package layout is
  built by `scripts/build-cli-package.mjs`: self-contained ESM bundle
  (`dist/rift.mjs`), template + demo-shop/step5 assets + fake agent-browser
  fixture, zero runtime dependencies, installed via `pnpm pack:cli` tarball
  (`@rift/cli@0.1.0`, ~268 KB) and smoke-tested from an unrelated directory
  with `doctor` + full `demo` + evidence checks + `validate`
  ([record](docs/acceptance/onboarding-smoke.md), **PENDING REVIEW**; npm
  registry publish pending npm credentials). Root README rewritten as a
  landing page; full verification matrix moved to `docs/status.md`; new
  `docs/guides/quickstart.md`; CI adds a packaged-tarball smoke step running
  the full demo and checking `evidence/demo-regression-1.json` +
  `demo-summary.json` + post-demo `doctor`.
  The `explore-step5` and `phase1-loop` test harnesses were switched from
  synchronous `spawnSync`/`execFileSync` to async `exec`/`execFile` so long
  nested runs no longer block the vitest worker event loop (`Timeout calling
  onTaskUpdate` false red with all tests passing). Review follow-ups:
  `parseOptions` accepts explicit boolean flags (so `doctor --json <dir>`
  cannot swallow the next token), docs consistently separate source-checkout
  (`node apps/cli/dist/main.js ...`) from packaged (`rift ...`) invocations,
  generated demo README/output state the source alternative, and the publish
  manifest drops the misleading `playwright` keyword.

- **`rift configure` real-provider end-to-end smoke** — clean Conduit
  copy with read-only unguided `article.read_flow` overlay; provider
  fields and BYOK secret reference configured only via `rift configure`
  (`framework.ai` untouched before). `configure --check` passed with env
  (READY) and failed honestly without env; `validate` passed;
  `rift explore --execute` used that profile with real provider and
  completed `article.read` in 2 steps / 12,492 tokens (fixtures cleaned,
  candidate review-pending, Stage B not run). Key value absent from all
  artifacts. Record:
  `docs/acceptance/configure-real-provider-smoke.md`; **ACCEPTED,
  declared by maintainer 2026-12-23**.

- **Explorer domain context + output headroom (RFC-0002)** — project
  `domain/` docs are passed to the proposer as bounded/redacted
  `domainContext` business reference (deterministic sorted, max 8 docs /
  4,000 total chars; secret values redacted; no target/step/scope/
  plannedWrites hints), prompt explains it is reference not
  authorization. Decoy fixture overlay adds
  `examples/demo-shop-decoy/domain/checkout-rules.md` (business rule:
  only `待支付` orders refundable; terminal orders are not). Default
  per-call output cap raised 4,096 → 8,192 after real Series 9 hit
  `finish_reason=length` reasoning-only truncation; error diagnostics
  preserved exact usage. Real Series 10 (after headroom fix) still
  picked `ORD-DECOY-001 已完成` despite the rule, but the new
  declared-container resolution executed the app-rejected authorized
  `申请退款` (`matches=1`, footer decoy untouched) and then recovery
  failed (banner text not actionable); partial candidate has unresolved
  gaps and is not confirmable. Records:
  `docs/acceptance/unguided-decoy-pilot-series9-record.md`,
  `docs/acceptance/unguided-decoy-pilot-series10-record.md`; **both
  ACCEPTED as failure findings, declared by maintainer 2026-12-23** (not
  decoy-robustness passes).

- **Explorer ambiguous planned-write container resolution** — in
  unguided `resolved-target` mode, when a planned L-WRITE action's
  locators are globally ambiguous and omit `scope.container`, the
  session now resolves the exact declared target inside its hidden
  pre-declared container(s) only (same action kind + target name/role;
  exactly one match in exactly one declared container; otherwise
  ambiguous/fail-closed). This addresses duplicate authorized vs footer
  buttons (Series 7 `申请退款` ambiguity); no target hints reach the
  proposer and policy still matches the resolved target/container.
  Unit tests cover successful bracketed resolution and fail-closed
  missing container. Real decoy Series 8 never reached the detail page:
  model proposed the orders-page promo `申请退款` decoy and policy paused
  before any click (8,536 tokens / 1 step, no candidate; record:
  `docs/acceptance/unguided-decoy-pilot-series8-record.md`; **ACCEPTED
  as a failure finding, declared by maintainer 2026-12-23** (not a
  decoy-robustness pass).

- **Explorer semantic grouping + `scope_semantic` proposal support
  (RFC-0002)** — observation `snapshot` is now a nested accessibility
  tree (children preserve list/listitem/container groups; refs/testids
  stripped) instead of a flat node bag; proposer prompt, structured
  schema and validation allow `scope_semantic` candidates with `role` +
  exact anchor `description` (+ optional target `name`). Provider
  no-content responses now preserve reported usage/finish_reason/
  reasoning-only diagnostics (no token undercount) and the default
  per-call output cap is 4,096 tokens while total exploration budget
  remains authoritative. Real decoy Series 6 failed on provider empty
  content (no action); after the diagnostics/headroom fix, Series 7
  used `scope_semantic` to open the completed decoy order
  (`ORD-DECOY-001 已完成`) and then paused on an ambiguous refund anchor
  (`退款状态：` matched 2 targets) with no refund click; partial candidate
  has unresolved gaps and is not confirmable. Records:
  `docs/acceptance/unguided-decoy-pilot-series6-record.md`,
  `docs/acceptance/unguided-decoy-pilot-series7-record.md`; **both
  ACCEPTED as failure findings, declared by maintainer 2026-12-23** (not
  decoy-robustness passes). Tests cover nested observation grouping,
  scope_semantic accept/reject validation, and no-content usage
  accounting.

- **Repair review gate (Phase 3, RFC-0001 §11.4)** — productized the human
  review step that the real repair pilots previously performed by hand:
  `rift repair --candidate` now also writes an immutable draft snapshot
  (`.rift/candidate-drafts/<id>.json`); `rift repair --confirm
  <candidate-id> [--by <name>]` diffs human edits into `edit_log` /
  `human_edits`, binds `confirmed_content_sha256`, marks
  `review.status: approved`, and writes a Confirmation Record; `rift repair
  --reject <candidate-id> --reason <text>` records rejection without
  deleting history. `rift verify` now blocks repair candidates until this
  review passes (pending/rejected/hand-edited/missing audit/hash mismatch
  all fail before gates); binding metadata (scenario, `repair_of`, recipe
  identity/version) cannot be rewritten during review. Canonical content
  hash and edit diff exclude system verification/promotion metadata so a
  failed attempt does not invalidate an approval. Shared diff logic moved
  to `@rift/contracts`; unit + CLI integration tests added; docs:
  `docs/guides/phase3-diagnosis-evolution.md`.

- **Unguided decoy Series 5 fail-closed finding accepted** — real
  provider on `examples/demo-shop-decoy/` targeted the promo decoy
  `申请退款` button on the orders list instead of opening the
  refundable order; policy paused `PAUSE_FOR_HUMAN` before any click
  (no fake/real entry or `真实支付` clicked), no candidate, 3,647
  tokens / 1 step, `SAFETY_BLOCKED` negative knowledge. **ACCEPTED as
  a failure/fail-closed finding, declared by maintainer 2026-12-23**: record
  `docs/acceptance/unguided-decoy-pilot-series5-record.md`; decoy
  robustness remains unanswered, not a pass.

- **Accepted mobile real-device and unguided decoy findings** —
  declared by maintainer 2026-12-23: `docs/acceptance/mobile-real-device.md`
  covers the Android 7.1.1 Meizu MX6 evidence (Settings probe,
  demo-shop Android fixture, `scope_semantic` positive probe);
  iOS/other devices and negative duplicate-anchor cases remain
  unverified. Unguided decoy Series 3/4 attempts 1
  (`docs/acceptance/unguided-decoy-pilot-record.md`,
  `docs/acceptance/unguided-decoy-pilot-series4-record.md`) are
  accepted as failure findings (no candidate; decoy robustness
  unanswered, not a pass).

- **`rift configure` provider setup (RFC-0001 §14)** — local BYOK setup
  UX for exploration: edits only `rift.yaml` `framework.ai.{enabled,
  provider,model,api_key_secret,base_url}` and the matching
  `credentials.<name>.secret` reference (comments preserved). Flags:
  `--enable`/`--disable`, `--provider` (`openai-compatible` default,
  `openai`), `--model`, `--base-url`/`--no-base-url` (HTTPS except
  loopback HTTP, no embedded credentials), `--api-key-secret`,
  `--credential`, `--project`; bare command prints redacted status;
  `--check` validates schema, BYOK resolution, endpoint safety and
  `RIFT_SECRET_<REF>` presence without network calls or writes.
  Plaintext key flags and key-shaped secret references are refused and
  never echoed; resulting profile is schema/`validateByokSecret`
  checked before writing. Tests cover setup, redaction, rejection
  without writes, staged updates, disable, and readiness; docs:
  `docs/guides/configure.md`.

- **Conduit real-failure repair closure (Phase 3, RFC-0001 §11)** —
  restored the historical retired `article.favorite.web@1.0.0`
  recipe in a copy and reproduced a real three-article
  `AMBIGUOUS_LOCATOR` failure on local Conduit via real
  agent-browser/Chrome (`llmCalls: 0`). `diagnose` classified
  `SCRIPT_BUG` (0.90); `--apply-health` moved the old recipe
  `HEALTHY -> SUSPECT` (one diagnosis, not BROKEN). `repair
  --candidate` first exposed a gap (only `scope.container` variants
  reused), fixed in `@rift/evolution` to reuse compatible same-step
  `scope_semantic` knowledge variants without inventing anchors;
  fresh rerun produced review-pending candidate
  `repair-article-favorite-web-conduit-repair2-fail-1`. maintainer approved
  the candidate with 0 human edits. Verify already surfaced two real
  environment/framework defects, fixed with tests: (1) bounded
  browser session names (`browserSessionName`, max 48 chars +
  deterministic hash) because long verify session names overflow the
  agent-browser socket path limit; (2) successful verification
  restores a candidate's SUSPECT/BROKEN health to HEALTHY so the
  verified new version is reusable. Final verify passed
  G1/G2/G4/G5/G6 (G3 not triggered; failure at G5 old v1 reproduced);
  promoted `article.favorite.web@1.0.1` TESTED, 10/10 zero-LLM
  regressions passed with `favorites_count="( 1 )"` evidence and
  fixture cleanup; repair success rate 100% (1/1). Record:
  `docs/acceptance/conduit-repair-pilot-record.md`; **ACCEPTED,
  declared by maintainer 2026-12-23**. All three verify attempts (one failed
  on session-name limit) are recorded honestly.

- **Conduit KNOWLEDGE_STALE repair closure (Phase 3, RFC-0001 §11)** —
  second real repair category: injected stale locator in a copy
  (`article.open_global_feed`: old `Global` vs actual current UI
  `Global Feed`; real Conduit/Chrome, app unchanged) produced a real
  `LOCATOR_NOT_FOUND` (`llmCalls: 0`, fixtures cleaned).
  `diagnose` → `KNOWLEDGE_STALE` (0.75), `--apply-health` moved the old
  recipe `HEALTHY -> SUSPECT`. `repair --candidate` correctly did not
  invent a locator, recording a human-review TODO; maintainer approved and
  edited the candidate semantic + locator to `Global Feed` (3 logged
  field edits / 0 agent-invented) before verify. G1/G2/G4/G5/G6 passed
  (G3 not triggered; G5 old stale v2 failed, candidate passed,
  `SUSPECT -> HEALTHY`); promoted `article.favorite.web@2.0.1` TESTED,
  10/10 zero-LLM regressions passed with `favorites_count="( 1 )"` and
  fixture cleanup; Repair Success Rate 100% (1/1). Record:
  `docs/acceptance/conduit-knowledge-stale-repair-record.md`;
  **ACCEPTED, declared by maintainer 2026-12-23**.

- **Unguided form input refs + write path on Conduit (RFC-0002)** —
  `scenario.input_refs` declares credential-secret references the
  proposer may use as fill `action.input.valueRef` (refs + descriptions
  only; session refuses undeclared refs fail-closed; candidate maps to
  `value_from.secret`, never literals). Real-provider pilot on
  self-hosted Conduit (`article.author`: New Article → fill title/
  summary/body → Publish Article, L-WRITE planned targets). Attempts:
  1 failed on nested `action.action.input` placement (fixed shape
   clarity + retry budget reset + optional pilot cleanup); 2 executed
  the full path then exhausted 45k budget before completion (fixed
  one-time first-turn `responseRequirements` to stop repeating static
  instructions in history); 3 generated candidate
  `article-author-explore-exp-20261222183844`. maintainer confirmed with 0
  edits; verify G1/G2/G4/G6 passed (G3 not triggered); promoted
  `article.author.web@1.0.0` TESTED; 10/10 zero-LLM regressions passed
  with `article_title` evidence and fixture cleanup. Explorer
  observations and runner-web candidate matching strip icon-font
  private-use glyphs. Record:
  `docs/acceptance/conduit-unguided-write-pilot-record.md`;
  **ACCEPTED, declared by maintainer 2026-12-23**. The earlier read-only pilot is
  also **ACCEPTED, declared by maintainer 2026-12-23**
  (`docs/acceptance/conduit-unguided-pilot-record.md`).

- **Conduit real-target unguided exploration pilot (RFC-0002)** — first
  unguided exploration on a real React app (self-hosted Conduit) instead
  of the demo-shop fixture; new `article.read` gap, reuse
  `identity.login`, fixture-owned seeded article. Three attempts within
  the pre-registered cap exposed and fixed: `scenario.assertion_specs.*.
  extract` locators for apps without data-testids; conditional structured
  schema requirement for `gap/step/action` plus bounded shape-only
  retries for invalid proposals; scenario data-factory fixtures executed
  by `explore` with teardown. Attempt 3 generated candidate
  `article-read-explore-exp-20261222162352`; maintainer confirmed with 0 edits;
  verify G1/G2/G4/G6 passed (G3 not triggered); promoted
  `article.read.web@1.0.0` TESTED; 10/10 zero-LLM regressions passed
  with `article_title` evidence and fixture cleanup. Record:
  `docs/acceptance/conduit-unguided-pilot-record.md`; assets:
  `examples/conduit/unguided/`; **ACCEPTED, declared by maintainer 2026-12-23**.

- **Real-device `scope_semantic` probe (runner-mobile)** — fixture app
  now exposes the last-added product; overlay probe
  `examples/demo-shop/android-fixture/probes/` clicks the repeated
  `加入购物车` button with exact anchors `苹果` then `香蕉` on the Meizu
  MX6 (Android 7.1.1). `mobile-scope-semantic-2` PASSED 6/6 steps, both
  assertions, `llmCalls: 0`; each `scope_semantic` step `matches=1` via
  the flat full-snapshot repeating-unit rule and acted/extracted through
  the resolved `@ref` (`apple_last_added="苹果"`, `apple_cart_count="1"`,
  `banana_last_added="香蕉"`, `banana_cart_count="2"`). Demo-shop
  `checkout.happy_path` re-passed on the updated fixture
  (`mobile-demo-shop-final-2`). Design decision 2, acceptance record,
  guide and matrix updated; duplicate-anchor real-device negatives and
  iOS remain unverified. **ACCEPTED, declared by maintainer 2026-12-23**
  (Android 7.1.1 Meizu MX6 evidence only).

- **Demo-shop Android recipes on a physical device (runner-mobile)** —
  committed source-only fixture app `examples/demo-shop/android-fixture/`
  (`com.example.demoshop`) built with SDK command-line tools; existing
  Android recipes run unchanged. `checkout.happy_path` PASSED 8/8 steps
  and both business-state contracts with `llmCalls: 0`, real scope
  disambiguation (`globalMatches=2`, container `matches=1`). Fixes found
  by the real app: use the full snapshot tree instead of `-i` (drops
  static headings/text), accept package-qualified Android test ids
  (`pkg:id/name`), and extract via the resolved `@ref`. Baseline shows
  Flyme blocks screenshots after a password-variation field; fixture
  uses plain text `密码` for evidence. Record/evidence:
  `docs/acceptance/mobile-real-device.md`,
  `examples/demo-shop/android-fixture/`; **ACCEPTED, declared by maintainer
  2026-12-23** (Android 7.1.1 Meizu MX6 evidence only).

- **Real Android device validation (runner-mobile)** — first physical-device
  probe (Meizu MX6, Android 7.1.1) through agent-device 0.22.6 on system
  Settings: open/snapshot, role-kind match/extract, `fill --settle`, back
  navigation, screenshot and evidence capture passed with zero LLM;
  duplicate labels failed closed with `AMBIGUOUS_LOCATOR`. Runner-mobile
  now prefers the real snapshot's semantic `kind` over the OEM widget
  `type` (`ImageButton`, `SearchEditText`). Record and evidence:
  `docs/acceptance/mobile-real-device.md`, `examples/android-device-probe/`;
  **ACCEPTED, declared by maintainer 2026-12-23** (Android 7.1.1 Meizu MX6
  evidence only).

- **Icon-font accessible-name portability (runner-web)** — strips
  Unicode private-use icon-font glyphs from snapshot accessible names
  for `role_name` and web `scope_semantic` matching, and extracts
  `role_name` evidence text via the resolved ref. Self-hosted Conduit
  publish/favorite regressions pass unchanged with Ionicons CDN glyphs
  present (`examples/conduit/probes/icon-cdn-portability/`).

- **Unguided exploration pilot (PRs #30–#32)** — Series 1–2 real-provider
  runs on the local demo-shop. Series 1 was a weak-pass finding;
  assertion-contract context and step assertion schema defects were
  found and fixed (PRs #30/#31). Series 2: attempt 2 and one fresh
  repeat (attempt 3) passed Stage A+B with 0 human edits, verify
  G1/G2/G4/G6, 10/10 zero-LLM regressions; stop-loss cap reached,
  second repeat not run. **Series 2 ACCEPTED as strong pass with
  conditions** by maintainer 2026-12-22 (multi-order/decoy robustness
  untested, app-only scope). See
  docs/acceptance/unguided-pilot-2026-12-22.md.
- **Mobile `scope_semantic` alignment (PR #29)** — mobile anchor
  semantics aligned with web (shared resolver, exact anchor,
  fail-closed duplicates); fake-device verified, real-device snapshot
  shape still unverified.
- **Real k6 run (PR #28)** — k6 v2.4.0 against localhost demo-shop;
  summary parser fixed from live output (`rate|value`, p99 stats).
  Verdict **ACCEPTED** by maintainer 2026-12-22; forced threshold-breach path
  (real k6 exit 99) exercised 2026-12-22. Toy target, no think time,
  real-app load unverified. See docs/acceptance/k6-real-run.md.
- **Evidence/fixture gaps (PR #27)** — HTTP/page error text into
  evidence fields (redacted, capped; diagnose can reach DATA_ISSUE),
  web fill templating of fixture fields, cleanup
  `idempotent_statuses`/`optional` steps. Real Conduit duplicate-title
  422 probe confirms HTTP error evidence → DATA_ISSUE on the real
  backend; web UI 422 renders an empty page, and runner-web now
  captures the last failing Fetch/XHR response (`http_error_status` /
  `http_error_body`) so the web publish 422 also diagnoses DATA_ISSUE
  from evidence alone — see `docs/acceptance/phase3-real-corpus.md` and
  `examples/conduit/probes/duplicate-title-422/`. The CDN Ionicon
  accessible-name drift on this Mac remains an open recipe-portability
  finding.
- **Conduit real-app validation + semantic list-item scope** —
  self-hosted Conduit (RealWorld) login/publish/favorite verified with
  fixture-owned data lifecycle; `scope_semantic` list-item resolution
  re-verified from the repo project in a 3-article feed
  (`conduit-favorite-v2` promoted TESTED, favorite 10/10 zero-LLM,
  evidence indexes committed). See
  docs/acceptance/conduit-validation.md and
  docs/design/locator-semantic-scope.md.

- **Explore Step 3 infrastructure (RFC-0002)** — OpenAI-compatible
  provider adapter behind the Provider Contract (BYOK secret ref,
  structured output, error taxonomy), policy-gated agent-browser
  ExplorationSession, trace recording + Evidence Bundle export,
  four-dimension budget with failure-inclusive cost accounting, and
  the exploration loop driver producing draft/gap records (candidate
  generation remains Step 4). Tested with mock HTTP, a scripted fake
  provider, and the fake agent-browser at Step 3 time; the real
  provider/Chrome run came with Step 5 (ACCEPTED 2026-12-21, see
  docs/acceptance/step5-explore-closure.md).

- **Phase 1 formally accepted 2026-12-19** — real Chrome + agent-browser
  closure acceptance (10/10 consecutive regressions, second-scenario
  Capability reuse, zero-LLM by construction); Phase 1 interfaces frozen.
  See [docs/acceptance/phase1-closure.md](docs/acceptance/phase1-closure.md).

## Hardening (P0/P1/P2)

Hardening within the frozen RFC-0001 baseline; no new concepts. Items
land incrementally and are only claimed here at the level actually
verified — see the capability matrix in [README.md](README.md) for
implemented vs fake-tested vs real-environment-verified per area.

- **P0 (correctness/safety):** tightening of locator scoping, assertion
  evidence requirements and related contract checks so ambiguous or
  weakly-evidenced runs fail instead of passing silently. (Details land
  with the individual changes; not every P0 item is in yet.)
- **P1 (real-environment verification):** real-browser E2E against
  agent-browser + Chrome on the demo-shop example, as a manual/weekly
  workflow (`.github/workflows/e2e-real.yml`) plus a local equivalent
  (`scripts/e2e-real.sh`, [guide](docs/guides/e2e-real.md)). Default CI
  stays fake/deterministic and does not gate on it. Mobile
  (agent-device) and performance (k6) remain **not** real-environment
  verified; the remote runner remains localhost-verified only.
- **P2 (supply chain & docs):** all third-party GitHub Actions pinned to
  full commit SHAs with version comments, kept current by Dependabot
  (`.github/dependabot.yml`, weekly); README capability matrix,
  5-minute quickstart and example outputs; fresh-repo walkthrough
  integration test (`init` → hand-authored knowledge → validate /
  compile / regression, independent of the demo-shop example).

## Phase 6 — Scale governance
Remote runner (`runner serve` + `regression --remote`, compiled-plan
allowlist, token secret references, localhost-default bind), CI composite
action with impact-selected regression + JUnit/Markdown/metrics/dashboard
artifacts, `rift impact` (changed files → selected scenarios), knowledge
health governance (`knowledge health`, aging double condition, queues,
history), self-contained HTML dashboard, multi-project workspace
aggregation.

## Phase 5 — Mobile, performance & cross-platform
agent-device CLI adapter (semantic locators, count-before-act ambiguity
failure), k6 performance adapter (deterministic script compilation,
thresholds as assertions), per-platform recipe selection, cross-platform
coverage matrix, remote-runner endpoint/health basics.

## Phase 4 — API & data infrastructure
HTTP Runner Adapter (secret-reference auth, JSON evidence extraction),
OpenAPI endpoint checks, data-factory fixtures (real backend IDs, cleanup
always runs), deterministic mock record/replay with explicit stale failure,
Web+API evidence cross-validation under one Assertion Contract.

## Phase 3 — Failure diagnosis & knowledge evolution
Unified failure classification (evidence-based hypothesis + confidence,
UNKNOWN for human review), health management (single PRODUCT_BUG /
ENVIRONMENT never degrades recipe health), failure clustering, repair
candidates, gates G3 (negative verification) + G5 (fail-to-pass).

## Phase 2 — RSI knowledge reuse
Knowledge Registry with L0–L3 progressive retrieval (exact ID/tag, scope
filtering, token similarity — no vector DB), resolve with explicit
exploration gaps, candidate promote/retire, impact analysis, compile-drift
detection, reuse/token metrics with exact definitions.

## Phase 1 — Web deterministic execution loop
agent-browser Runner Adapter (semantic locators, ambiguity failure),
Compiler with provenance, Assertion Engine, Evidence index with SHA-256,
candidate verification gates G1/G2/G4/G6, demo-shop example, 10× stability.

## Phase 0 — Engineering foundation
pnpm monorepo, core contracts, JSON Schemas (template/schema consistency
tested), CLI `init`/`validate`, Runner Adapter Protocol, CI baseline.
