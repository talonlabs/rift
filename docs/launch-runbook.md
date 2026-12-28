# Public repository launch runbook

Status: **PREPARATION ONLY — runbook for maintainer execution.** No neutral
GitHub organization, no public repository, no external push, and no npm
publication has been performed. Publishing the repository comes first; npm
publish and the promotion article stay on hold for about one week.

Decision inputs: fresh public repository under the neutral org/name
`talonlabs/rift` (shared npm org `@talonlabs`); single squashed root commit;
GitHub noreply author/committer identity; the current private repository stays
private/archived.

## 0. Prepared local artifact (verified)

Artifact directory: `<artifact-dir>` (local machine only; not committed).

- Clean export archive: `rift-public-477.tar.gz`
  - 706,643 bytes; SHA-256
    `e6e439171bad79fa92b0c27a6e005d3cdc37053c0d294a7c4552fe5cde97713d`
    (recorded in `rift-public-477.tar.gz.sha256`).
  - Prepared from the 477-file manifest (file list from main snapshot
    `8ab92cc55ff0a69d443d692ebe0a29e868593a28`) with launch-prep copy/status/URL
    updates applied; excludes prep-only `docs/export-plan.md` and this runbook.
- Exact manifest: `manifest.txt` — 477 sorted tracked paths, SHA-256
  `267a1c28473ad5ba61652ffbae6d63d5a45cb1cd25ec9cc612a3218fdab28886`
  (`manifest.txt.sha256`); extracted clean tree also at `<artifact-dir>/tree/`
  with no `.git/`.
- PII/secret scan on the extracted 477-file tree: **0 hits** for personal
  email/ID, local username, operator-local absolute/home paths, internal role
  names, internal task/issue IDs, old owner handle, or internal operator tags
  in Markdown. Fixture-only `@example.com` strings and two documented
  non-personal synthetic/portable path strings remain (see
  `docs/export-plan.md`).
- Clean-tree demo verification from the prepared archive (fresh temp
  directory, no `.git`, no pre-existing `node_modules`):
  - `pnpm install --frozen-lockfile` exit 0; `pnpm build` exit 0;
    `pnpm demo <demo-dir>` exit 0 (internal 21,390 ms, wall 22.44 s);
    `validate <demo-dir> --quiet` PASSED.
  - Output labels `FAKE scripted provider + FAKE agent-browser`; 3/3
    zero-LLM regressions; candidate
    `order-request-refund-explore-exp-20261224051821` (TESTED; canonical
    SHA-256 `4d01ee17198931f495d1fe58f87b98c6643b44838bbde2b545b52cbc7339fbfb`).
  - Evidence SHA-256: run 1
    `13d589b0fb8a2f39eff13481f85986d59b28649f57a0fe00977a5231ed2de57d`,
    run 2 `d19fa3685d41d2af10589b67758fff985d21ad17ee1b83a00ea4ae77c418d451`,
    run 3 `36e3e12928b4e3d43f997aa78f75871278e005e873c357e1a73c8fd57f76e82b`,
    summary `cfc2c1b67209455e05e2517e7a999fa82a1ad4428545e1a83ce7a69e86d6c4d9`.
  - Demo is explicitly fake-tested/offline; not real-provider/real-browser
    evidence.

If regenerating instead of using the prepared archive: archive the current
`main` tree, exclude prep-only files (`docs/export-plan.md`,
`docs/launch-runbook.md`), refresh `manifest.txt`, recompute archive SHA-256,
re-run the PII scan and demo verification above.

## 1. Create the neutral GitHub organization

1. Sign in to the maintainer GitHub account (push-block / noreply settings
   already enabled).
2. Use the neutral organization `talonlabs` (URL
   `https://github.com/talonlabs`); confirm the public repository name `rift`
   is available under that org.
3. Keep billing/contact details private; use the account's GitHub noreply
   identity for future commits. Do not copy repositories or members from the
   current private repository unless needed for ownership.

## 2. Create the fresh public repository

1. Create an **empty** public repository `talonlabs/rift` — do **not**
   initialize with a README, `.gitignore`, license, or template (keeps the
   export as a single root commit).
2. Do not import history from the current private repository; do not make the
   current private repository public. Keep it private/archived.

## 3. Verify the prepared archive

```bash
export ARTIFACT_DIR="<artifact-dir>"
WORK="$(mktemp -d)"
cd "$ARTIFACT_DIR"
shasum -a 256 -c rift-public-477.tar.gz.sha256
tar -xzf rift-public-477.tar.gz -C "$WORK"
(cd "$WORK" && find . -type f | sed 's|^\./||' | sort) \
  | diff -u "$ARTIFACT_DIR/manifest.txt" -
test "$(find "$WORK" -type f | wc -l | tr -d ' ')" = "477"
test ! -e "$WORK/.git"
```

Optional final local smoke from `$WORK` (use a demo directory outside the
tree): `pnpm install --frozen-lockfile && pnpm build && pnpm demo <demo-dir>`;
expect exit 0, fake-tested labels, 3/3 zero-LLM regressions. The recorded
verification above already passed for this exact archive hash.

## 4. Confirm talonlabs URLs, then create the single squashed root commit

Public-facing URLs and package metadata now use `talonlabs/rift` (and the
publishable package is `@talonlabs/rift`). Before committing the export tree,
confirm there are no leftover placeholders:

```bash
cd "$WORK"
! grep -rn '<neutral-org>\|riftqa\|@rift/cli' README.md apps/cli/README.md \
  docs/guides/quickstart.md scripts/build-cli-package.mjs \
  templates/default/.github/workflows/ci.yml
grep -n 'talonlabs/rift\|@talonlabs/rift' README.md apps/cli/README.md \
  docs/guides/quickstart.md scripts/build-cli-package.mjs \
  templates/default/.github/workflows/ci.yml
pnpm install --frozen-lockfile && pnpm build && pnpm demo <fresh-demo-dir>
```

The file list stays 477; after any late URL edits the prepared archive hash no
longer applies to the edited tree (expected). Commit from the finalized tree:

```bash
cd "$WORK"
git init -b main
git config user.name "<noreply-name>"
git config user.email "<noreply-email>"
git add -A
git commit -m "Initial public release: RIFT v0.1.0

Evidence-first AI E2E testing:
exploration produces reviewable candidates,
human confirmation and gates verify,
regression runs with zero LLM calls.

- RFC-0001 phases 0–6 implemented; RFC-0002 exploration workflow
- Deterministic fake-tested CLI demo (explore → gates → 3× zero-LLM regression)
- Evidence labels separate implemented / fake-tested / real-verified
- Unguided pilot benchmark and acceptance records included
- MIT licensed"
```

Use the maintainer-confirmed GitHub noreply identity for **both author and
committer** (replace placeholders; never the personal email). Verify before
pushing:

```bash
test "$(git rev-list --count HEAD)" = "1"
test -z "$(git remote)"
test -z "$(git tag -l)"
git log -1 --format='%H%n%an <%ae>%n%cn <%ce>%n%s'
git ls-tree -r --name-only HEAD | sort | diff -u "$ARTIFACT_DIR/manifest.txt" -
```

Expected: exactly 1 root commit; no remotes/tags; author and committer show
the noreply identity; manifest diff is empty.

## 5. Push to the public repository

```bash
git remote add origin https://github.com/talonlabs/rift.git
git push -u origin main
```

If the push is rejected by GitHub email privacy protection, check the commit
author/committer email is the noreply identity and repo-local `user.email` is
set; never disable the push-block setting or push a personal-email commit.
Confirm the remote points to the new public repo, not the old private repo.

## 6. Enable CI and repository settings

1. GitHub Actions: allow workflows if prompted; the pushed commit triggers
   `ci.yml` on `main`. Confirm the `build` job passes (lint, build, typecheck,
   full test suite, packaged CLI tarball + full demo smoke, other smoke steps).
2. Repository settings → Security: enable **Private vulnerability reporting**
   (required by `SECURITY.md`); enable secret scanning / push protection and
   Dependabot alerts if available for the account/repo.
3. Confirm the maintainer account setting **Block command line pushes that
   expose my email** remains enabled.
4. Optional recommended hardening: protect `main` (require pull requests/status
   checks); do not enable auto-publish/npm workflows yet.
5. Repository description/topics can use the prepared launch copy after
   maintainer review; hold external posts.

## 7. Verify from a public clone

Run from a fresh temp directory outside all local checkouts:

```bash
cd "$(mktemp -d)"
git clone https://github.com/talonlabs/rift.git rift-public
cd rift-public
test "$(git rev-list --count HEAD)" = "1"
git log -1 --format='%H%n%an <%ae>%n%cn <%ce>%n%s'
test "$(git ls-files | wc -l | tr -d ' ')" = "477"
pnpm install --frozen-lockfile
pnpm build
pnpm demo /tmp/rift-public-demo
node apps/cli/dist/main.js validate /tmp/rift-public-demo --quiet
```

Expect: one commit with noreply author/committer, 477 tracked files, demo exit
0 with fake-tested labels and 3/3 zero-LLM regressions, validation PASSED,
working tree clean (demo outside repo). Record public repo URL, commit SHA,
Actions run URL, and demo evidence hashes for launch evidence.

## 8. URL/name references finalized before commit

Public-facing files now point at `talonlabs/rift` / `@talonlabs/rift`:

| File | Reference |
|---|---|
| `README.md` | clone URL `https://github.com/talonlabs/rift.git` |
| `apps/cli/README.md` | README + verification-status links on `talonlabs/rift` |
| `docs/guides/quickstart.md` | clone URL `https://github.com/talonlabs/rift.git` |
| `scripts/build-cli-package.mjs` | generated package name `@talonlabs/rift`; `repository` / `homepage` / `bugs` URLs |
| `templates/default/.github/workflows/ci.yml` | composite action reference `talonlabs/rift/.github/actions/rift@main` |

Pre-commit checks: no `<neutral-org>`, `riftqa`, or `@rift/cli` remains in
public-facing package/docs URLs; run `pnpm lint`, `pnpm test`, `pnpm pack:cli`
and a fresh-prefix install + `rift demo`; generated package metadata points at
`https://github.com/talonlabs/rift`; refresh any documented tarball/hash
evidence changed by the update. If any URL reference changes after launch,
open the first normal PR in the public repo with the same checks. npm publish
and the promotion article remain held until the separate maintainer go-ahead
(~one week).

## 9. Hold / do-not-do list

- Do not create the org/repo or push from the preparation agent; maintainer
  executes account-level steps.
- Do not make the current private repository public; do not push old history.
- Do not publish `@talonlabs/rift` to npm or post the promotion article yet.
- Do not backfill or alter benchmark/evidence numbers during URL updates.
