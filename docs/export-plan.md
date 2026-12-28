# Fresh public repository export plan

Status: **PREPARATION ONLY — no fresh repository created, nothing pushed or
published.** Export execution waits for maintainer go-ahead and the exact
GitHub noreply identity (author name + email; placeholders below until
supplied).

## 1. Source manifest and prepared export artifact

- File-list reference snapshot: main `8ab92cc55ff0a69d443d692ebe0a29e868593a28`
  (477 tracked paths). Launch-prep fixes (hero/copy wording, status
  reconciliation, `talonlabs` public URLs / `@talonlabs/rift` package metadata)
  are applied in the prepared tree/archive below and do not change that path
  list. **Do not export directly from `8ab92cc`** — it predates those fixes.
- Current prepared artifact (verified; details in
  [`docs/launch-runbook.md`](launch-runbook.md) §0):
  `<artifact-dir>/rift-public-477.tar.gz` — 706,643 bytes, SHA-256
  `e6e439171bad79fa92b0c27a6e005d3cdc37053c0d294a7c4552fe5cde97713d`.
- Tracked files: **477**. Sorted manifest SHA-256:
  `267a1c28473ad5ba61652ffbae6d63d5a45cb1cd25ec9cc612a3218fdab28886`
  (`<artifact-dir>/manifest.txt`).
- Verification/extraction command (prepared archive; not run against an
  external destination):

  ```bash
  shasum -a 256 -c <artifact-dir>/rift-public-477.tar.gz.sha256
  tar -xzf <artifact-dir>/rift-public-477.tar.gz -C <export-dir>
  (cd <export-dir> && find . -type f | sed 's|^\./||' | sort) \
    | diff -u <artifact-dir>/manifest.txt -
  ```

  The archive yields exactly the 477 tracked files and no `.git` directory.
- This planning document (`docs/export-plan.md`) is prep-only internal material
  and is **not** part of the 477-file export; it should be **excluded** from
  the fresh public repository (as should `docs/launch-runbook.md`). If the
  export tree is refreshed later, recompute the archive hash/manifest and keep
  the same exclusions.

### Desensitized-tree confirmation (PII / secrets)

Scanned all 477 exported files (clean archive without `.git`):

- 0 hits: personal email/ID, local username, operator-local absolute paths
  (user-home, private temp and folders roots), home-directory tool paths,
  internal role names, internal task/issue IDs, and internal operator tags.
- Zero real credentials/private keys; no `.env`, key, or credential files
  tracked. Remaining `sk-…` strings are explicit unit/integration test fixtures.
- Email-shaped strings are fixture-only: `rift@example.com` and
  `p4ss@example.com` (not personal addresses).
- Non-personal synthetic/portable path exceptions retained:
  `/home/someone/.rift/manifest.json` in a unit test and
  `~/Library/Android/sdk` default in the Android fixture build script.
- Repository/package URLs use `talonlabs/rift` and the publishable package is
  `@talonlabs/rift`; the old owner handle has **0 hits** in the tracked tree.
  Confirm those URLs before export (runbook §4 / §8).
- Git history, PRs, Issues, and PR/Issue bodies/comments from the current
  private repository are **not** exported when using `git archive` + fresh
  `git init`; the old repository must remain private (see option (b) rationale
  in `docs/release.md`).

### Clean-tree demo verification (2026-12-24)

Prepared-archive verification (current launch-prep artifact; runbook §0;
extracted in a temporary directory outside any checkout with no `.git` or
pre-existing `node_modules`) - see `docs/launch-runbook.md` §0 for the current
artifact verification record; this section is superseded by it if regenerated:

```bash
tar -xzf <artifact-dir>/rift-public-477.tar.gz -C <export-dir>
cd <export-dir>
pnpm install --frozen-lockfile   # exit 0
pnpm build                       # exit 0
pnpm demo <demo-dir>             # exit 0, wall 22.44 s
node apps/cli/dist/main.js validate <demo-dir> --quiet  # Validation PASSED
```

Observed demo result:

- `✓ demo complete in 21390 ms — 1 fake explore → verify gates → 3/3 zero-LLM
  regressions`; labels `FAKE scripted provider + FAKE agent-browser`;
  candidate `order-request-refund-explore-exp-20261224051821` (TESTED).
- Evidence indexes:
  - `demo-regression-1.json` SHA-256
    `13d589b0fb8a2f39eff13481f85986d59b28649f57a0fe00977a5231ed2de57d`
  - `demo-regression-2.json` SHA-256
    `d19fa3685d41d2af10589b67758fff985d21ad17ee1b83a00ea4ae77c418d451`
  - `demo-regression-3.json` SHA-256
    `36e3e12928b4e3d43f997aa78f75871278e005e873c357e1a73c8fd57f76e82b`
  - `demo-summary.json` SHA-256
    `cfc2c1b67209455e05e2517e7a999fa82a1ad4428545e1a83ce7a69e86d6c4d9`
- Demo is explicitly fake-tested/offline; it does not claim real-provider or
  real-browser evidence (real-environment claims remain in `docs/status.md`).

## 2. Initial-commit plan (single squashed commit)

- Fresh repository, fresh history: **one root commit** on `main`; no parent,
  no copied remotes/tags/refs, no old `.git/`.
- Author/committer identity: **GitHub noreply identity supplied by maintainer**
  (author name/email placeholders `<noreply-name>` / `<noreply-email>`;
  confirm it is the account's noreply address, never the personal email).
  Format note: GitHub noreply is the numeric account id + `+` + username at
  `users.noreply.github.com`; confirm the exact value from GitHub Emails
  settings before export.
- Commit message draft (English):

  ```text
  Initial public release: RIFT v0.1.0

  Evidence-first AI E2E testing:
  exploration produces reviewable candidates,
  human confirmation and gates verify,
  regression runs with zero LLM calls.

  - RFC-0001 phases 0–6 implemented; RFC-0002 exploration workflow
  - Deterministic fake-tested CLI demo (explore → gates → 3× zero-LLM regression)
  - Evidence labels separate implemented / fake-tested / real-verified
  - Unguided pilot benchmark and acceptance records included
  - MIT licensed
  ```

- Draft commands (not executed; run only after maintainer go-ahead; follow
  `docs/launch-runbook.md` §3–§4 for archive verification and URL confirmation):

  ```bash
  tar -xzf <artifact-dir>/rift-public-477.tar.gz -C <export-dir>
  cd <export-dir>
  # Confirm public URLs / package name already use talonlabs (runbook §4 / §8)
  pnpm install --frozen-lockfile && pnpm build && pnpm demo <fresh-demo-dir>
  git init -b main
  git add -A
  GIT_AUTHOR_NAME="<noreply-name>" GIT_AUTHOR_EMAIL="<noreply-email>" \
  GIT_COMMITTER_NAME="<noreply-name>" GIT_COMMITTER_EMAIL="<noreply-email>" \
    git commit -m "Initial public release: RIFT v0.1.0"
  git log --format='%H %an <%ae> %cn <%ce> %s' -1
  git ls-tree -r --name-only HEAD | sort | diff -u <manifest-file> -
  ```

  Pre-push checks: exactly 1 commit; author/committer both noreply; tree matches
  the 477-file manifest (prep docs excluded); no `<neutral-org>` / `riftqa`
  placeholders remain; package metadata uses `@talonlabs/rift` and
  `github.com/talonlabs/rift`; no personal email/secrets in commit metadata or
  tree; demo exit 0.

## 3. Repository name/owner options

- **Option A — keep the current owner handle and name `<current-owner>/rift`**
  - First rename the current private repository (for example to
    `<current-owner>/rift-private-archive`) so the name is free, then create a
    fresh public repository with the same final URL/name and export tree.
  - Pros: README clone URLs, apps/cli README links, quickstart URLs and package
    metadata (`scripts/build-cli-package.mjs`) stay valid without edits; fastest
    launch. Old PR/issue links remain on the renamed private archive only.
  - Cons: public URLs/metadata expose the personal GitHub owner handle.
  - Files impacted: none (URLs unchanged); current private repo rename needed.
- **Option B — new neutral org/name `talonlabs/rift`** (**chosen**)
  - Create/choose the neutral GitHub organization `talonlabs` and fresh public
    repository `rift`, then export the same tree. Shared npm org is
    `@talonlabs`; publishable package is `@talonlabs/rift`.
  - Pros: removes the remaining personal GitHub handle from public URLs and
    package metadata; consistent with no personal-identifier exposure.
  - Cons: required updating URLs before export (5 tracked files:
    `README.md`, `apps/cli/README.md`, `docs/guides/quickstart.md`,
    `scripts/build-cli-package.mjs`, `templates/default/.github/workflows/ci.yml`)
    and repacking/publishing metadata later; old internal links/branches stay
    on the private repo.
  - Public URLs and package metadata now use `talonlabs/rift` /
    `@talonlabs/rift` in those files. Re-run build/demo/pack verification and
    refresh archive hash/demo evidence before export (file list stays 477;
    manifest file-list SHA is unchanged by URL text edits alone).
- **Recommendation: Option B (`talonlabs/rift`)** — selected for zero personal
  handle exposure in the public repository. Never flip the current private
  repository to public; export to the fresh repository and keep the old repo
  private/archived.

## 4. Go / no-go checklist (maintainer)

- [ ] Confirm the prepared export archive from `docs/launch-runbook.md` §0
      (477-file manifest; file list from snapshot `8ab92cc...` plus applied
      launch-prep fixes; if the tree is refreshed, recompute archive hash and
      manifest; exclude `docs/export-plan.md` and `docs/launch-runbook.md`).
- [ ] Confirm Option B (`talonlabs/rift` / `@talonlabs/rift`) URLs and package
      metadata in the 5 public URL files per runbook §4 / §8; refresh
      build/demo/package checks.
- [ ] Supply exact GitHub noreply author/committer identity; confirm local Git
      push-block setting is enabled and no personal email remains in commit
      metadata (do not reuse old commits).
- [ ] Approve fresh public repository creation + first push; do not make the
      current private repository public.
- [ ] Decide whether to publish npm after fresh repo exists (separate release
      go/no-go; no npm publish in this task).
- [ ] Confirm any public launch copy/article is posted only after go-ahead.

## Appendix — exact export manifest (477 tracked files from main `8ab92cc55ff0a69d443d692ebe0a29e868593a28`)

```text
.github/actions/rift/action.yml
.github/dependabot.yml
.github/workflows/ci.yml
.github/workflows/e2e-real.yml
.github/workflows/explore-step5.yml
.github/workflows/phase2-closure.yml
.gitignore
CHANGELOG.md
CONTRIBUTING.md
LICENSE
README.md
SECURITY.md
apps/cli/README.md
apps/cli/package.json
apps/cli/src/commands/api.ts
apps/cli/src/commands/compile.ts
apps/cli/src/commands/configure.ts
apps/cli/src/commands/dashboard.ts
apps/cli/src/commands/demo.ts
apps/cli/src/commands/diagnose.ts
apps/cli/src/commands/doctor.ts
apps/cli/src/commands/explore.ts
apps/cli/src/commands/impact.ts
apps/cli/src/commands/init.ts
apps/cli/src/commands/knowledge.ts
apps/cli/src/commands/metrics.ts
apps/cli/src/commands/mock.ts
apps/cli/src/commands/regression.ts
apps/cli/src/commands/repair.ts
apps/cli/src/commands/report.ts
apps/cli/src/commands/runner.ts
apps/cli/src/commands/validate.ts
apps/cli/src/commands/verify.ts
apps/cli/src/commands/workspace.ts
apps/cli/src/lib/assets.ts
apps/cli/src/lib/knowledge.ts
apps/cli/src/lib/options.ts
apps/cli/src/lib/plan.ts
apps/cli/src/lib/remote-health.ts
apps/cli/src/lib/remote.ts
apps/cli/src/lib/run.ts
apps/cli/src/lib/runs.ts
apps/cli/src/lib/version.ts
apps/cli/src/main.ts
apps/cli/src/project.ts
apps/cli/tsconfig.json
biome.json
docs/ADR/README.md
docs/RFC/README.md
docs/RFC/RFC-0001.md
docs/RFC/RFC-0002-explore.md
docs/acceptance/conduit-knowledge-stale-repair-record.md
docs/acceptance/conduit-repair-pilot-record.md
docs/acceptance/conduit-unguided-pilot-record.md
docs/acceptance/conduit-unguided-write-pilot-record.md
docs/acceptance/conduit-validation.md
docs/acceptance/configure-real-provider-smoke.md
docs/acceptance/k6-real-run.md
docs/acceptance/mobile-real-device.md
docs/acceptance/onboarding-smoke.md
docs/acceptance/phase1-closure.md
docs/acceptance/phase2-closure.md
docs/acceptance/phase3-real-corpus.md
docs/acceptance/saucedemo-unguided-pilot-record.md
docs/acceptance/step5-explore-closure.md
docs/acceptance/unguided-decoy-pilot-record.md
docs/acceptance/unguided-decoy-pilot-relay.md
docs/acceptance/unguided-decoy-pilot-series10-record.md
docs/acceptance/unguided-decoy-pilot-series4-record.md
docs/acceptance/unguided-decoy-pilot-series5-record.md
docs/acceptance/unguided-decoy-pilot-series6-record.md
docs/acceptance/unguided-decoy-pilot-series7-record.md
docs/acceptance/unguided-decoy-pilot-series8-record.md
docs/acceptance/unguided-decoy-pilot-series9-record.md
docs/acceptance/unguided-pilot-2026-12-21.md
docs/acceptance/unguided-pilot-2026-12-22.md
docs/acceptance/unguided-pilot-record.md
docs/architecture/README.md
docs/benchmark.md
docs/design/locator-semantic-scope.md
docs/guides/README.md
docs/guides/configure.md
docs/guides/e2e-real.md
docs/guides/explore-step5.md
docs/guides/explore-unguided.md
docs/guides/phase1-web-loop.md
docs/guides/phase2-knowledge-reuse.md
docs/guides/phase3-diagnosis-evolution.md
docs/guides/phase4-api-data.md
docs/guides/phase5-mobile-performance.md
docs/guides/phase6-scale-governance.md
docs/guides/quickstart.md
docs/release.md
docs/status.md
examples/android-device-probe/README.md
examples/android-device-probe/evidence/mobile-real-ambiguous-1.json
examples/android-device-probe/evidence/mobile-real-probe-2.json
examples/android-device-probe/negative/capabilities/settings.ambiguous_probe.yaml
examples/android-device-probe/negative/recipes/settings.ambiguous_probe.android.yaml
examples/android-device-probe/negative/scenarios/settings.ambiguous_negative.yaml
examples/android-device-probe/observations/mobile-real-probe-baseline-1.json
examples/android-device-probe/project/assertions/settings.display_ready.yaml
examples/android-device-probe/project/capabilities/settings.display_probe.yaml
examples/android-device-probe/project/recipes/settings.display_probe.android.yaml
examples/android-device-probe/project/rift.yaml
examples/android-device-probe/project/scenarios/settings.real_device_smoke.yaml
examples/conduit/README.md
examples/conduit/probes/duplicate-title-422/README.md
examples/conduit/probes/duplicate-title-422/capabilities/probe.duplicate_article.yaml
examples/conduit/probes/duplicate-title-422/evidence/conduit-422-api-probe-1.diagnosis.json
examples/conduit/probes/duplicate-title-422/evidence/conduit-422-api-probe-1.json
examples/conduit/probes/duplicate-title-422/observations/web-publish-422-diagnosis.json
examples/conduit/probes/duplicate-title-422/observations/web-publish-422-evidence.json
examples/conduit/probes/duplicate-title-422/observations/web-publish-422-network-diagnosis.json
examples/conduit/probes/duplicate-title-422/observations/web-publish-422-network-evidence.json
examples/conduit/probes/duplicate-title-422/recipes/probe.duplicate_article.api.yaml
examples/conduit/probes/duplicate-title-422/scenarios/probe.duplicate_article.yaml
examples/conduit/probes/icon-cdn-portability/README.md
examples/conduit/probes/icon-cdn-portability/evidence/conduit-cdn-favorite-1.json
examples/conduit/probes/icon-cdn-portability/evidence/conduit-cdn-publish-1.json
examples/conduit/project/assertions/article.favorited.yaml
examples/conduit/project/assertions/article.published.yaml
examples/conduit/project/assertions/identity.authenticated.yaml
examples/conduit/project/candidates/conduit-favorite-v1.yaml
examples/conduit/project/candidates/conduit-favorite-v2.yaml
examples/conduit/project/candidates/conduit-login-v1.yaml
examples/conduit/project/candidates/conduit-publish-v1.yaml
examples/conduit/project/capabilities/article.favorite.yaml
examples/conduit/project/capabilities/article.publish.yaml
examples/conduit/project/capabilities/identity.login.yaml
examples/conduit/project/evidence/.gitkeep
examples/conduit/project/evidence/conduit-fav-ambiguity-probe.json
examples/conduit/project/evidence/conduit-fav-regression-1.json
examples/conduit/project/evidence/conduit-fav-regression-10.json
examples/conduit/project/evidence/conduit-fav-regression-2.json
examples/conduit/project/evidence/conduit-fav-regression-3.json
examples/conduit/project/evidence/conduit-fav-regression-4.json
examples/conduit/project/evidence/conduit-fav-regression-5.json
examples/conduit/project/evidence/conduit-fav-regression-6.json
examples/conduit/project/evidence/conduit-fav-regression-7.json
examples/conduit/project/evidence/conduit-fav-regression-8.json
examples/conduit/project/evidence/conduit-fav-regression-9.json
examples/conduit/project/evidence/conduit-fav2-regression-1.json
examples/conduit/project/evidence/conduit-fav2-regression-2.json
examples/conduit/project/evidence/conduit-fav2-regression-3.json
examples/conduit/project/evidence/conduit-fav3-regression-1.json
examples/conduit/project/evidence/conduit-fav3-regression-10.json
examples/conduit/project/evidence/conduit-fav3-regression-2.json
examples/conduit/project/evidence/conduit-fav3-regression-3.json
examples/conduit/project/evidence/conduit-fav3-regression-4.json
examples/conduit/project/evidence/conduit-fav3-regression-5.json
examples/conduit/project/evidence/conduit-fav3-regression-6.json
examples/conduit/project/evidence/conduit-fav3-regression-7.json
examples/conduit/project/evidence/conduit-fav3-regression-8.json
examples/conduit/project/evidence/conduit-fav3-regression-9.json
examples/conduit/project/evidence/conduit-fav3-verify.json
examples/conduit/project/evidence/conduit-pub-regression-1.json
examples/conduit/project/evidence/conduit-pub-regression-10.json
examples/conduit/project/evidence/conduit-pub-regression-2.json
examples/conduit/project/evidence/conduit-pub-regression-3.json
examples/conduit/project/evidence/conduit-pub-regression-4.json
examples/conduit/project/evidence/conduit-pub-regression-5.json
examples/conduit/project/evidence/conduit-pub-regression-6.json
examples/conduit/project/evidence/conduit-pub-regression-7.json
examples/conduit/project/evidence/conduit-pub-regression-8.json
examples/conduit/project/evidence/conduit-pub-regression-9.json
examples/conduit/project/evidence/conduit-pub2-regression-1.json
examples/conduit/project/evidence/conduit-pub2-regression-10.json
examples/conduit/project/evidence/conduit-pub2-regression-2.json
examples/conduit/project/evidence/conduit-pub2-regression-3.json
examples/conduit/project/evidence/conduit-pub2-regression-4.json
examples/conduit/project/evidence/conduit-pub2-regression-5.json
examples/conduit/project/evidence/conduit-pub2-regression-6.json
examples/conduit/project/evidence/conduit-pub2-regression-7.json
examples/conduit/project/evidence/conduit-pub2-regression-8.json
examples/conduit/project/evidence/conduit-pub2-regression-9.json
examples/conduit/project/evidence/conduit-pub3-regression-1.json
examples/conduit/project/evidence/conduit-pub3-regression-10.json
examples/conduit/project/evidence/conduit-pub3-regression-2.json
examples/conduit/project/evidence/conduit-pub3-regression-3.json
examples/conduit/project/evidence/conduit-pub3-regression-4.json
examples/conduit/project/evidence/conduit-pub3-regression-5.json
examples/conduit/project/evidence/conduit-pub3-regression-6.json
examples/conduit/project/evidence/conduit-pub3-regression-7.json
examples/conduit/project/evidence/conduit-pub3-regression-8.json
examples/conduit/project/evidence/conduit-pub3-regression-9.json
examples/conduit/project/evidence/evidence-index.json
examples/conduit/project/evidence/run-2026-12-21T05-59-40-537Z-verify-conduit-login-v1.json
examples/conduit/project/evidence/run-2026-12-21T05-59-48-338Z-verify-conduit-favorite-v1.json
examples/conduit/project/evidence/run-2026-12-21T05-59-58-218Z-verify-conduit-publish-v1.json
examples/conduit/project/fixtures/conduit.feed_alpha.yaml
examples/conduit/project/fixtures/conduit.feed_beta.yaml
examples/conduit/project/fixtures/conduit.published_article.yaml
examples/conduit/project/fixtures/conduit.seeded_article.yaml
examples/conduit/project/fixtures/conduit.session.yaml
examples/conduit/project/generated/.gitkeep
examples/conduit/project/recipes/article.favorite.web.yaml
examples/conduit/project/recipes/article.publish.web.yaml
examples/conduit/project/recipes/identity.login.web.yaml
examples/conduit/project/rift.yaml
examples/conduit/project/scenarios/article.favorite_flow.yaml
examples/conduit/project/scenarios/article.publish_flow.yaml
examples/conduit/project/scenarios/identity.login_flow.yaml
examples/conduit/setup.sh
examples/conduit/unguided/README.md
examples/conduit/unguided/article.author.yaml
examples/conduit/unguided/article.author_flow.yaml
examples/conduit/unguided/article.read.yaml
examples/conduit/unguided/article.read_flow.yaml
examples/conduit/unguided/conduit.read_article.yaml
examples/conduit/unguided/conduit.ui_article.yaml
examples/demo-shop-decoy/README.md
examples/demo-shop-decoy/app.js
examples/demo-shop-decoy/assertions/orders.listed.yaml
examples/demo-shop-decoy/domain/checkout-rules.md
examples/demo-shop-decoy/index.html
examples/demo-shop-decoy/serve.mjs
examples/demo-shop-decoy/unguided/checkout.refund.yaml
examples/demo-shop/README.md
examples/demo-shop/android-fixture/.gitignore
examples/demo-shop/android-fixture/AndroidManifest.xml
examples/demo-shop/android-fixture/README.md
examples/demo-shop/android-fixture/build.sh
examples/demo-shop/android-fixture/evidence/mobile-demo-shop-final-1.json
examples/demo-shop/android-fixture/evidence/mobile-demo-shop-final-2.json
examples/demo-shop/android-fixture/observations/mobile-demo-shop-1.json
examples/demo-shop/android-fixture/probes/assertions/probe.cart_sequence.yaml
examples/demo-shop/android-fixture/probes/capabilities/probe.cart_semantic.yaml
examples/demo-shop/android-fixture/probes/evidence/mobile-scope-semantic-2.json
examples/demo-shop/android-fixture/probes/recipes/probe.cart_semantic.android.yaml
examples/demo-shop/android-fixture/probes/scenarios/probe.cart_semantic.yaml
examples/demo-shop/android-fixture/src/com/example/demoshop/MainActivity.java
examples/demo-shop/app.js
examples/demo-shop/index.html
examples/demo-shop/project/.gitignore
examples/demo-shop/project/README.md
examples/demo-shop/project/api/openapi.yaml
examples/demo-shop/project/assertions/cart.checkout_ready.yaml
examples/demo-shop/project/assertions/checkout.performance.yaml
examples/demo-shop/project/assertions/identity.authenticated.yaml
examples/demo-shop/project/assertions/order.api_verified.yaml
examples/demo-shop/project/assertions/order.created.yaml
examples/demo-shop/project/assertions/orders.listed.yaml
examples/demo-shop/project/candidates/checkout-submit-order-v2.yaml
examples/demo-shop/project/capabilities/account.view_orders.yaml
examples/demo-shop/project/capabilities/cart.add_item.yaml
examples/demo-shop/project/capabilities/checkout.load_test.yaml
examples/demo-shop/project/capabilities/checkout.submit_order.yaml
examples/demo-shop/project/capabilities/identity.login.yaml
examples/demo-shop/project/capabilities/order.verify.yaml
examples/demo-shop/project/domain/.gitkeep
examples/demo-shop/project/domain/checkout-rules.md
examples/demo-shop/project/evidence/.gitkeep
examples/demo-shop/project/evidence/k6-real-2026-12-21.json
examples/demo-shop/project/evidence/k6-real-breach-2026-12-22.json
examples/demo-shop/project/fixtures/.gitkeep
examples/demo-shop/project/fixtures/test.user.yaml
examples/demo-shop/project/generated/.gitkeep
examples/demo-shop/project/generated/account.view_orders.plan.json
examples/demo-shop/project/generated/checkout.api_happy_path.plan.json
examples/demo-shop/project/generated/checkout.cart_ready.plan.json
examples/demo-shop/project/generated/checkout.cross_validated.plan.json
examples/demo-shop/project/generated/checkout.happy_path.android.plan.json
examples/demo-shop/project/generated/checkout.happy_path.ios.plan.json
examples/demo-shop/project/generated/checkout.happy_path.plan.json
examples/demo-shop/project/generated/checkout.performance.k6.js
examples/demo-shop/project/generated/checkout.performance.performance.k6.js
examples/demo-shop/project/generated/checkout.performance.performance.plan.json
examples/demo-shop/project/generated/checkout.performance.plan.json
examples/demo-shop/project/generated/checkout.with_factory.plan.json
examples/demo-shop/project/knowledge/index.json
examples/demo-shop/project/mocks/payment-status.json
examples/demo-shop/project/recipes/account.view_orders.web.yaml
examples/demo-shop/project/recipes/cart.add_item.android.yaml
examples/demo-shop/project/recipes/cart.add_item.api.yaml
examples/demo-shop/project/recipes/cart.add_item.ios.yaml
examples/demo-shop/project/recipes/cart.add_item.web.yaml
examples/demo-shop/project/recipes/checkout.load_test.performance.yaml
examples/demo-shop/project/recipes/checkout.submit_order.android.yaml
examples/demo-shop/project/recipes/checkout.submit_order.api.yaml
examples/demo-shop/project/recipes/checkout.submit_order.ios.yaml
examples/demo-shop/project/recipes/checkout.submit_order.web.yaml
examples/demo-shop/project/recipes/identity.login.android.yaml
examples/demo-shop/project/recipes/identity.login.api.yaml
examples/demo-shop/project/recipes/identity.login.ios.yaml
examples/demo-shop/project/recipes/identity.login.web.yaml
examples/demo-shop/project/recipes/order.verify.api.yaml
examples/demo-shop/project/rift.yaml
examples/demo-shop/project/scenarios/account.view_orders.yaml
examples/demo-shop/project/scenarios/checkout.api_happy_path.yaml
examples/demo-shop/project/scenarios/checkout.cart_ready.yaml
examples/demo-shop/project/scenarios/checkout.cross_validated.yaml
examples/demo-shop/project/scenarios/checkout.happy_path.yaml
examples/demo-shop/project/scenarios/checkout.performance.yaml
examples/demo-shop/project/scenarios/checkout.with_factory.yaml
examples/demo-shop/serve.mjs
examples/demo-shop/step5/checkout.refund.yaml
examples/demo-shop/step5/order.request_refund.yaml
examples/demo-shop/unguided/checkout.refund.yaml
examples/saucedemo/project/assertions/identity.authenticated.yaml
examples/saucedemo/project/capabilities/identity.login.yaml
examples/saucedemo/project/recipes/identity.login.web.yaml
examples/saucedemo/project/rift.yaml
examples/saucedemo/project/scenarios/identity.login_flow.yaml
examples/saucedemo/unguided/README.md
examples/saucedemo/unguided/product.view.yaml
examples/saucedemo/unguided/product.view_flow.yaml
package.json
packages/assertion/README.md
packages/assertion/package.json
packages/assertion/src/index.ts
packages/assertion/tsconfig.json
packages/compiler/README.md
packages/compiler/package.json
packages/compiler/src/index.ts
packages/compiler/tsconfig.json
packages/contracts/README.md
packages/contracts/package.json
packages/contracts/src/candidate-review.ts
packages/contracts/src/canonical-hash.ts
packages/contracts/src/css-selector.ts
packages/contracts/src/index.ts
packages/contracts/src/semantic-scope.ts
packages/contracts/src/session-name.ts
packages/contracts/tsconfig.json
packages/core/README.md
packages/core/package.json
packages/core/src/index.ts
packages/core/tsconfig.json
packages/evidence/README.md
packages/evidence/package.json
packages/evidence/src/index.ts
packages/evidence/tsconfig.json
packages/evolution/README.md
packages/evolution/package.json
packages/evolution/src/index.ts
packages/evolution/tsconfig.json
packages/explorer/README.md
packages/explorer/package.json
packages/explorer/src/budget.ts
packages/explorer/src/candidate.ts
packages/explorer/src/index.ts
packages/explorer/src/loop.ts
packages/explorer/src/policy.ts
packages/explorer/src/provider.ts
packages/explorer/src/redact.ts
packages/explorer/src/session.ts
packages/explorer/src/trace.ts
packages/explorer/tsconfig.json
packages/knowledge/README.md
packages/knowledge/package.json
packages/knowledge/src/index.ts
packages/knowledge/tsconfig.json
packages/reporter/README.md
packages/reporter/package.json
packages/reporter/src/index.ts
packages/reporter/tsconfig.json
packages/runner-api/README.md
packages/runner-api/package.json
packages/runner-api/src/index.ts
packages/runner-api/tsconfig.json
packages/runner-mobile/README.md
packages/runner-mobile/package.json
packages/runner-mobile/src/index.ts
packages/runner-mobile/tsconfig.json
packages/runner-performance/README.md
packages/runner-performance/package.json
packages/runner-performance/src/index.ts
packages/runner-performance/tsconfig.json
packages/runner-protocol/README.md
packages/runner-protocol/package.json
packages/runner-protocol/src/index.ts
packages/runner-protocol/tsconfig.json
packages/runner-web/README.md
packages/runner-web/package.json
packages/runner-web/src/index.ts
packages/runner-web/tsconfig.json
packages/schema/README.md
packages/schema/package.json
packages/schema/schemas/assertion.schema.json
packages/schema/schemas/candidate.schema.json
packages/schema/schemas/capability.schema.json
packages/schema/schemas/evidence.schema.json
packages/schema/schemas/fixture.schema.json
packages/schema/schemas/negative-knowledge.schema.json
packages/schema/schemas/project.schema.json
packages/schema/schemas/recipe.schema.json
packages/schema/schemas/scenario.schema.json
packages/schema/src/index.ts
packages/schema/tsconfig.json
pnpm-lock.yaml
pnpm-workspace.yaml
schemas/assertion.schema.json
schemas/candidate.schema.json
schemas/capability.schema.json
schemas/evidence.schema.json
schemas/fixture.schema.json
schemas/negative-knowledge.schema.json
schemas/project.schema.json
schemas/recipe.schema.json
schemas/scenario.schema.json
scripts/build-cli-package.mjs
scripts/e2e-real.sh
scripts/explore-step5-fake-provider.mjs
scripts/explore-step5-prepare.mjs
scripts/explore-step5-stage.mjs
scripts/explore-step5.sh
scripts/explore-unguided-decoy.sh
scripts/explore-unguided.sh
scripts/sha256-manifest.mjs
templates/default/.github/workflows/ci.yml
templates/default/.gitignore
templates/default/README.md
templates/default/api/.gitkeep
templates/default/assertions/identity.authenticated.yaml
templates/default/candidates/.gitkeep
templates/default/capabilities/identity.login.yaml
templates/default/domain/.gitkeep
templates/default/domain/README.md
templates/default/evidence/.gitkeep
templates/default/fixtures/.gitkeep
templates/default/generated/.gitkeep
templates/default/knowledge/.gitkeep
templates/default/mocks/.gitkeep
templates/default/recipes/identity.login.web.yaml
templates/default/rift.yaml
templates/default/scenarios/example.login.yaml
tests/contract/runner-protocol.test.ts
tests/contract/runner-web.test.ts
tests/fixtures/fake-agent-browser.mjs
tests/fixtures/fake-agent-device.mjs
tests/fixtures/fake-k6.mjs
tests/fixtures/fake-scope-browser.mjs
tests/integration/cli.test.ts
tests/integration/fresh-repo-walkthrough.test.ts
tests/integration/hardening-scoped-execution.test.ts
tests/integration/onboarding.test.ts
tests/integration/phase1-loop.test.ts
tests/integration/phase2-knowledge.test.ts
tests/integration/phase3-diagnosis.test.ts
tests/integration/phase4-api.test.ts
tests/integration/phase5-mobile-performance.test.ts
tests/integration/phase6-scale.test.ts
tests/tsconfig.json
tests/unit/compiler-assertion.test.ts
tests/unit/compiler-health-gate.test.ts
tests/unit/core.test.ts
tests/unit/decoy-fixture.test.ts
tests/unit/evidence-fixture-gaps.test.ts
tests/unit/evolution.test.ts
tests/unit/explore-contracts.test.ts
tests/unit/explore-fixtures.test.ts
tests/unit/explore-policy-hardening.test.ts
tests/unit/explore-policy-read-boundary.test.ts
tests/unit/explore-policy-resolved-target.test.ts
tests/unit/explore-policy.test.ts
tests/unit/explore-step3-final-review.test.ts
tests/unit/explore-step3-hardening.test.ts
tests/unit/explore-step3.test.ts
tests/unit/explore-step4-hardening.test.ts
tests/unit/explore-step4.test.ts
tests/unit/explore-step5.test.ts
tests/unit/explore-unguided.test.ts
tests/unit/hardening-assertion-compiler.test.ts
tests/unit/knowledge.test.ts
tests/unit/phase6-knowledge.test.ts
tests/unit/remote-protocol.test.ts
tests/unit/reporter.test.ts
tests/unit/reuse-policy.test.ts
tests/unit/runner-api.test.ts
tests/unit/runner-mobile-performance.test.ts
tests/unit/runner-mobile-scope-semantic.test.ts
tests/unit/runner-selector-escaping.test.ts
tests/unit/schema.test.ts
tests/unit/semantic-scope.test.ts
tsconfig.json
vitest.config.ts
```
