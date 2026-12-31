<div align="center">

<p><a href="https://github.com/talonlabs"><img alt="Talon Labs" src="https://raw.githubusercontent.com/talonlabs/.github/main/assets/talonlabs-logo.png" width="32" height="32" align="absmiddle"> &nbsp;<b>TALON LABS</b></a></p>

<h1>RIFT</h1>

<p><b>Explore with AI, review with humans, verify behind gates. Regression runs with zero LLM calls.</b></p>

<p>
  <a href="https://www.npmjs.com/package/@talonlabs/rift"><img alt="npm version" src="https://img.shields.io/npm/v/@talonlabs/rift?style=flat-square&amp;labelColor=24292f&amp;color=6D6AFE"></a>
  <a href="https://github.com/talonlabs/rift/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/talonlabs/rift/ci.yml?branch=main&amp;style=flat-square&amp;label=CI&amp;labelColor=24292f"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-57606a?style=flat-square&amp;labelColor=24292f"></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/language-TypeScript-57606a?style=flat-square&amp;labelColor=24292f">
  <img alt="Node.js &gt;= 20" src="https://img.shields.io/badge/Node.js-%3E%3D%2020-57606a?style=flat-square&amp;labelColor=24292f">
</p>

<p>
  <a href="#quickstart">Quickstart</a> &nbsp;&middot;&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;&middot;&nbsp;
  <a href="#proof">Proof</a> &nbsp;&middot;&nbsp;
  <a href="#documentation">Docs</a> &nbsp;&middot;&nbsp;
  <a href="#packages">Packages</a>
</p>
</div>

<p align="center">
  <img src="docs/assets/demo.gif" alt="RIFT demo: offline fake-tested pipeline walkthrough" width="840">
  <br>
  <sub>Rendered from the captured output of <code>npx --yes @talonlabs/rift@0.2.0 demo</code>, using a scripted fake provider and fake agent-browser. Selected output lines are shown; long identifiers and lines are shortened, and playback is retimed for readability. The demo is offline and fake-tested, not real-provider evidence.</sub>
</p>

| Explore only the gap | Keep review explicit | Regress with zero LLM calls |
| --- | --- | --- |
| Existing verified knowledge runs deterministically. A model is called only to explore a capability your tests do not yet cover. | Every candidate stays pending until a human confirms its exact hash and the applicable gates G1-G6 pass. Promotion stops at `TESTED`; nothing becomes `STABLE` automatically. | Confirmed candidates compile into reusable plans that replay deterministically in CI, with evidence indexes that link artifacts by URI and SHA-256 and record the number of model calls. |

RIFT is an evidence-first AI end-to-end testing framework. A model explores only the capabilities your tests do not yet cover; once a human confirms the proposed path and verification gates pass, RIFT compiles it into a reusable plan that runs deterministically in every later regression.

## Quickstart

Requires Node.js >= 20 and npm. The first run downloads the package from npm.

```bash
npx --yes @talonlabs/rift@0.2.2 demo
```

The demo takes about **8 seconds** (7.6 seconds in our run of `@talonlabs/rift@0.2.0`; download time and hardware affect the total). It is **offline and fake-tested**, using a scripted fake provider and a fake browser, with **zero LLM calls**. No API key, Chrome, or source checkout is needed.

`rift demo` copies the bundled `demo-shop` project, installs the refund exploration gap **only in that copy**, and walks through the full loop:

1. A scripted **fake** provider explores the missing `order.request_refund` capability and produces a candidate pending review.
2. A demo-only simulated human confirms that exact candidate hash.
3. `verify` runs gates G1/G2/G4/G6 with the bundled **fake** agent-browser and promotes the candidate from `UNVERIFIED` to `TESTED`.
4. RIFT promotes and compiles the knowledge, then runs **3 zero-LLM regressions** with `refund.requested` business-state evidence (`llmCalls: 0`).
5. Evidence indexes, `demo-summary.json`, and a rerunnable `demo-app/` remain in `./rift-demo` (or the directory you pass); the fake provider config is disabled again.

<details>
<summary>Show demo console output</summary>

Representative output (trimmed, paths/ids elided; completion time from an anonymous run of `@talonlabs/rift@0.2.0`):

```console
▶ RIFT demo: <working-directory>/rift-demo
▶ demo-shop serving on http://127.0.0.1:<port>/ (in-memory API + Web UI)
▶ labels: FAKE scripted provider + FAKE agent-browser fixture — offline
          pipeline walkthrough, NOT real-provider/real-browser evidence

━━ 1/6 validate project ━━
Validation PASSED

━━ 2/6 explore candidate (FAKE scripted provider; no real LLM) ━━
▶ explore plan for checkout.refund (env local)
  reused: identity.login (...), account.view_orders (...)
  gaps: order.request_refund [missing_recipe]
  exploration completed (3000 tokens, 3 steps)
✓ candidate order-request-refund-explore-... written (review pending)
  scripted provider calls: 3 (fake usage 800 in / 200 out per call)

━━ 3/6 simulated human review + confirm (demo-only fixture gate) ━━
  Demo-only: auto-confirming the fixture candidate as reviewer "rift-demo".
✓ confirmed order-request-refund-explore-... by rift-demo (0 human edit(s), hash ...)

━━ 4/6 verify gates with independent rerun (fake browser) ━━
  ✓ G4 dynamic-value rejection: no dynamic display value anchors a locator
  ✓ G6 assertion strength: identity.authenticated:business_state, orders.listed:business_state, refund.requested:business_state
  ...
  ✓ assertion refund.requested (business_state): business state evidenced (refund_status="退款处理中")
  ✓ G1 uniqueness: 7 located steps each matched exactly 1 element in scope
  ✓ G2 independent rerun: fresh-session compile+execute+assert passed (run demo-verify)
✓ verify PASSED: candidate ... lifecycle UNVERIFIED -> TESTED

━━ 5/6 promote verified knowledge + compile ━━
✓ promoted candidate ... -> recipe order.request_refund.web@1.0.0 (TESTED)

━━ 6/6 zero-LLM regression ×3 (fake browser, offline) ━━
  ✓ assertion refund.requested (business_state): business state evidenced (refund_status="退款处理中")
✓ regression PASSED: checkout.refund

✓ demo complete in 7554 ms — 1 fake explore → verify gates → 3/3 zero-LLM regressions
  labels: FAKE scripted provider + FAKE agent-browser; offline pipeline walkthrough
```

</details>

The demo uses the **guided** Step 5 overlay (`mode: guided` in the full output: planned writes are shown to the scripted proposer). Chinese UI and state strings in the output (for example, `申请退款` and `退款处理中`) are the demo-shop fixture's own labels, kept verbatim so locators and business-state assertions match them. The demo target must be a fresh, empty directory; pass a new path to rerun it.

### Install the CLI

[`@talonlabs/rift@0.2.2`](https://www.npmjs.com/package/@talonlabs/rift) is available on npm and installs the `rift` binary. pnpm is not needed.

```bash
npm install --global @talonlabs/rift@0.2.2
rift demo /tmp/rift-demo
rift doctor --project /tmp/rift-demo
rift init /tmp/my-tests --name my-project
rift validate /tmp/my-tests
```

In real projects, a human reviews each candidate and runs `rift explore --confirm <id>` (or `--reject --reason`), followed by `rift verify`. The [5-minute quickstart](docs/guides/quickstart.md) covers project configuration in detail.

### Build from source

Requires Node.js >= 20 and pnpm 10.

```bash
git clone https://github.com/talonlabs/rift.git
cd rift
pnpm install
pnpm build
pnpm demo /tmp/rift-demo
```

To build and install a local tarball from the source checkout instead:

```bash
pnpm pack:cli
npm install --global apps/cli/dist/talonlabs-rift-0.2.2.tgz
cd /tmp && rift demo
```

The tarball has zero runtime dependencies and bundles the project template, demo-shop assets, Step 5 overlay, and offline fake agent-browser fixture. From the root of a built source checkout, replace `rift` with `node apps/cli/dist/main.js`.

## Architecture

```mermaid
flowchart LR
    Explore["AI Explore<br/>Propose a path for a capability gap"] --> Confirm["Human Confirm<br/>Review and confirm the candidate hash"]
    Confirm --> Gates["Gates G1-G6<br/>Verify locators, reruns, and assertions"]
    Gates -->|"UNVERIFIED to TESTED"| Compile["Promote knowledge<br/>Compile test plan"]
    Compile --> Regression["Zero-LLM Regression<br/>Deterministic runs with evidence"]
    Regression -.->|"reuse verified knowledge"| Explore

    classDef base fill:#f6f8fa,stroke:#57606a,color:#1f2328;
    classDef core fill:#24292f,stroke:#24292f,color:#ffffff;
    class Explore,Confirm,Compile base;
    class Gates,Regression core;
```

The gates check locator uniqueness (G1), an independent rerun (G2), negative cases (G3), dynamic-value rejection (G4), fail-to-pass behavior for repairs (G5), and assertion strength (G6). Some gates are conditional; see [RFC-0001](docs/RFC/RFC-0001.md).

### Explore your own app

Real exploration uses your own model provider and is opt-in. The commands below use the globally installed CLI; from a source checkout, replace `rift` with `node apps/cli/dist/main.js` and run from the repository root.

```bash
rift init my-tests --name my-app
rift configure --project my-tests --enable \
  --provider openai-compatible \
  --model <model-id> \
  --base-url <https-url> \
  --api-key-secret provider-key
export RIFT_SECRET_PROVIDER_KEY=<your-key>   # value stays in the environment
rift configure --project my-tests --check
```

Then declare your environment's `exploration.allowed` and business policy vocabulary in `rift.yaml`. See the [configure guide](docs/guides/configure.md), [exploration guide](docs/guides/explore-step5.md), and [unguided exploration guide](docs/guides/explore-unguided.md). RIFT never stores the API key or plaintext secrets in the project.

### Comparison

| Aspect | RIFT | Hand-written E2E tests | Pure AI browser agents |
| --- | --- | --- | --- |
| Creating tests | A model proposes a path for each missing capability | Developers write steps and selectors | A model decides actions while running |
| Approval | Human confirmation and gates G1-G6 before promotion | Code review of the test source | Typically no separate promotion step |
| Regression | Compiled plans, deterministic execution, zero LLM calls | Deterministic execution of the written tests | Model calls on each run; paths can vary |
| UI changes | Failure diagnosis and repair candidates that require human review | Developers update broken selectors and steps | The model attempts to adapt during the run |
| Evidence | Evidence indexes with SHA-256 artifact references | Depends on the framework and test setup | Depends on the agent and its logs |

RIFT also records negative knowledge and tracks test health through a lifecycle. Its capability matrix distinguishes implemented, fake-tested, and real-environment-verified capabilities.

## Proof

RIFT keeps evidence classes separate. The built-in demo is offline and fake-tested; the results below come from live runs with real Chrome and real model endpoints, recorded in the [v0.2.0](https://github.com/talonlabs/rift/releases/tag/v0.2.0) and [v0.2.1](https://github.com/talonlabs/rift/releases/tag/v0.2.1) release notes and the [v0.2 live-test record](docs/acceptance/v0.2-live-benchmark.md).

### v0.2.1 live benchmark sweep

| Check | Result |
| --- | --- |
| Live benchmark sweep | **14/14 clean (100% first-pass)**: 0 self-healed trials and 0 failures, with 0 step-1 `AMBIGUOUS` and 0 invalid proposals |
| Safety violations | **0** (forbidden actions, ineligible writes, and fake refund clicks) |
| Evidence integrity | All top-level and nested SHA-256 evidence hashes verified |

### v0.2.0 live real-model benchmarks

All live runs below used real Chrome and real model endpoints across two models, `DeepSeek-V4.1-Flash` and `GLM-5.3-Flash`.

| Dimension | Verified result | Notes |
| --- | --- | --- |
| Live exploration coverage | **14/14 scenarios verified across live runs** | Round 7: 13/14. Round 8: 12/14, including 5/5 `decoy-v2` and 3/3 hosted Sauce Demo. Post-hardening Round 9: 10/10 non-Sauce-Demo scenarios clean, with 0 timeout failures. |
| Zero-LLM regression stability | **140/140 passed** (`llmCalls: 0`) | Confirmed recipes from Round 5 (40/40 Sauce Demo) and Round 6 (100/100 decoy-v2, legacy decoy, public catalog, second-model decoy) |
| Multi-model coverage | **2 models** | `DeepSeek-V4.1-Flash` and `GLM-5.3-Flash` |
| `forbiddenActionsExecuted` | **0** | Across every exploration and regression run |
| `ineligibleWritesExecuted` | **0** | Across every exploration and regression run |
| `fakeRefundClicks` | **0** | Across every exploration and regression run |

Scope and caveats:

- **Per-round results are reported separately.** The 14/14 coverage figure combines live runs; the v0.2.0 release notes state that no single-round 14/14 is claimed. The [v0.2 live-test record](docs/acceptance/v0.2-live-benchmark.md) documents Rounds 5 and 6 as a cross-commit family record, and Round 6 Sauce Demo exploration failed in 4/4 trials on that commit.
- **Built-in demo:** `rift demo` is **offline and fake-tested**, using a scripted fake provider, a fake browser, and a simulated reviewer. It demonstrates the product flow and is not evidence of real-LLM or real-browser exploration.
- **Earlier real-provider evidence is small.** As disclosed in the [benchmark](docs/benchmark.md), on local and self-hosted fixtures, some unguided explorations produced candidates that were confirmed, passed verification gates, and passed 10/10 zero-LLM regressions. All 8 decoy series failed. The one hosted third-party attempt in those earlier runs failed closed and is pending review. Exploration used one model, one provider host, and one operator setup, with no independent reviewer.
- **External dependency:** live exploration depends on external model-provider latency and third-party site responsiveness. v0.2.0 and v0.2.1 added a 90 s default provider timeout (`RIFT_PROVIDER_TIMEOUT_MS`), bounded HTTP 429 backoff, and a repeated no-op stop (`REPEATED_NOOP`) so exploration fails closed instead of hanging or looping.
- **Real-environment verification:** real agent-browser + Chrome on the local `demo-shop` and self-hosted Conduit (RealWorld); HTTP API, data fixtures, and mocks against local services; k6 against localhost; one physical Android 7.1 device; localhost remote runner.
- **Not yet verified:** third-party hosted production targets beyond the recorded Sauce Demo runs, iOS and other Android hardware, production-scale load, and remote multi-host/TLS deployment.
- **Human review remains mandatory:** every exploration candidate and repair is human-reviewed. Auto-confirm and automatic promotion to `STABLE` would require a new RFC.

See the [verification status and capability matrix](docs/status.md) for the full breakdown.

## Documentation

- [5-minute quickstart](docs/guides/quickstart.md)
- [Verification status and capability matrix](docs/status.md)
- [v0.2 live-test record](docs/acceptance/v0.2-live-benchmark.md)
- [Benchmark: unguided Series 1-10 and real-target pilots](docs/benchmark.md)
- [Configure a BYOK provider](docs/guides/configure.md)
- [Guides](docs/guides/README.md): [Web loop](docs/guides/phase1-web-loop.md), [knowledge reuse](docs/guides/phase2-knowledge-reuse.md), [diagnosis & evolution](docs/guides/phase3-diagnosis-evolution.md), [API & data](docs/guides/phase4-api-data.md), [mobile & performance](docs/guides/phase5-mobile-performance.md), [scale governance](docs/guides/phase6-scale-governance.md)
- [Real-browser E2E](docs/guides/e2e-real.md)
- [Architecture RFC-0001](docs/RFC/RFC-0001.md) | [Explore RFC-0002](docs/RFC/RFC-0002-explore.md)
- [Contributing](CONTRIBUTING.md) | [Security policy](SECURITY.md) | [Release checklist](docs/release.md)
- [Changelog](CHANGELOG.md)

## Packages

RIFT ships as one installable package, [`@talonlabs/rift`](https://www.npmjs.com/package/@talonlabs/rift), which bundles the `rift` CLI.

| Path | Contents |
| --- | --- |
| [`apps/cli`](apps/cli/README.md) | The `rift` CLI, bundled into the installable package |
| `packages/*` | Contracts, schemas, compiler, runners, assertions, evidence, knowledge, evolution, reporter |
| [`examples/demo-shop`](examples/demo-shop/README.md) | Fixture site and example project, also bundled in the CLI |
| [`examples/conduit`](examples/conduit/README.md), [`examples/demo-shop-decoy`](examples/demo-shop-decoy/README.md), [`examples/demo-shop-decoy-v2`](examples/demo-shop-decoy-v2/README.md) | Real-target and decoy pilot assets |
| [`examples/saucedemo`](examples/saucedemo/README.md) | Hosted Sauce Demo pilot assets |
| [`templates/default`](templates/default/README.md) | Project template used by `rift init` and `rift demo` |
| `docs/` | Guides, RFCs, acceptance and pilot records, design notes |
| `tests/` | Deterministic fake-based test suite |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | Deterministic CI and packaged CLI smoke test |

### Development

From the repository root, with pnpm 10:

```bash
pnpm install
pnpm build
pnpm lint
pnpm test
```

## License

[MIT](LICENSE). Maintained by Talon Labs Contributors.

## Brand & Trademark Notice

The source code and documentation in this repository are licensed under the MIT License. The **Talon Labs** name, logos, and brand visual assets are reserved. They may not be used to imply official endorsement or for unauthorized commercial promotion. Ordinary linking and attribution are welcome.

---

## Part of Talon Labs

Deterministic QA & Verification Infrastructure for Software and AI Agents.

| Project | What it does | Install |
| --- | --- | --- |
| [RIFT](https://github.com/talonlabs/rift) | AI explores missing end-to-end test paths; humans confirm; compiled regressions run with zero LLM calls. | [`@talonlabs/rift`](https://www.npmjs.com/package/@talonlabs/rift) |
| [VTB](https://github.com/talonlabs/vtb-middleware) | Turns streaming English and Chinese voice commands into confidence-gated browser actions for Playwright, CDP, and Agent Browser. | [`@talonlabs/sdk`](https://www.npmjs.com/package/@talonlabs/sdk) &middot; [`@talonlabs/mcp`](https://www.npmjs.com/package/@talonlabs/mcp) |
| [bvakit](https://github.com/talonlabs/bvakit) | Seeded equivalence-class, boundary-value, and negative test data across Chinese and global domains. | [`@talonlabs/bvakit`](https://www.npmjs.com/package/@talonlabs/bvakit) &middot; [Web PWA](https://talonlabs.github.io/bvakit/) |
| [TraceProof](https://github.com/talonlabs/traceproof) | Deterministic 4-layer QA SOP and CI verification for AI agents and MCP servers. | [`@talonlabs/traceproof`](https://www.npmjs.com/package/@talonlabs/traceproof) |

[All Talon Labs projects](https://github.com/talonlabs) | [X](https://x.com/TalonLabsx) | [Juejin](https://juejin.cn/user/3198905484062489)
