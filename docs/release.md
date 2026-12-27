# Release checklist — `@talonlabs/rift`

RIFT is distributed as the public npm package
[`@talonlabs/rift`](https://www.npmjs.com/package/@talonlabs/rift), with source
and release notes in [GitHub Releases for `talonlabs/rift`](https://github.com/talonlabs/rift/releases).
The installed CLI binary is `rift`.

Historical note: before the move to Talon Labs, the CLI was published as `@riftqa/cli@0.1.0`; use `@talonlabs/rift` for all current installations and releases.

## Current release

| Item | Published value |
| --- | --- |
| npm package | [`@talonlabs/rift@0.1.0`](https://www.npmjs.com/package/@talonlabs/rift/v/0.1.0), `latest`, published 2026-12-27 |
| GitHub Release | [`v0.1.0`](https://github.com/talonlabs/rift/releases/tag/v0.1.0), published 2026-12-27 |
| Release commit | [`dccef91`](https://github.com/talonlabs/rift/commit/dccef91ce24dc58f44ef7c1fec5a5e9b3ef1e06e) |
| License | MIT |
| Runtime | Node.js >= 20; no runtime dependencies |

Published npm versions are immutable. Do not republish `0.1.0`; use a new
version for the next release.

### Published package verification

Verified anonymously against the public npm registry on 2026-12-28:

- Tarball: <https://registry.npmjs.org/@talonlabs/rift/-/rift-0.1.0.tgz>
- Size: 268,700 bytes; 71 files.
- SHA-256: `f3a319439ba6f4ded1198fd1c24a85a2bf2d7bd189bdcd48f28f98aec138c5b0`
- npm integrity:
  `sha512-cTQm3ka2jEUJngqiJhzXDqwXhp3Q72YV6R5e1EzvnOyEGdoeQ7b71988HPCHCFYU3xmYWcS2bIZ5hy232lM+MQ==`
- The downloaded tarball matches the registry's SHA-1 and SHA-512 integrity values.
- `npx --yes @talonlabs/rift@0.1.0 --version` → `0.1.0`.
- `npx --yes @talonlabs/rift@0.1.0 doctor --json` → exit 0, `ok: true`.
- `npx --yes @talonlabs/rift@0.1.0 demo` → exit 0, completed in 7,554 ms,
  with 3/3 zero-LLM regressions.
- `npx --yes @talonlabs/rift@0.1.0 validate rift-demo --quiet` → `Validation PASSED`.

The built-in demo uses a scripted fake provider and a fake agent-browser.
It verifies the offline pipeline and is not evidence of real-provider or
real-browser exploration.

## Preparing a future release

The commands below use `X.Y.Z` as a placeholder for the new version. Set it
once in the release shell, for example `export VERSION=0.1.1`, and create a
temporary directory with `export TMP="$(mktemp -d)"`.

### 1. Version and preflight

- [ ] Obtain maintainer approval for the release and its timing.
- [ ] Start from an up-to-date, clean `main` in
  [`talonlabs/rift`](https://github.com/talonlabs/rift).
- [ ] Choose a version that has not been published to npm or tagged on GitHub.
  Update the root `package.json`, `apps/cli/package.json`, and
  `apps/cli/src/lib/version.ts` together, along with `CHANGELOG.md` and any
  pinned version examples in the README.
- [ ] Merge the release preparation through a pull request and confirm that
  [CI](https://github.com/talonlabs/rift/actions/workflows/ci.yml) passes on
  the resulting `main` commit.
- [ ] Run the checks locally:

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm build
pnpm typecheck
pnpm test
pnpm demo "$TMP/source-demo"
```

Confirm that the build prints `✓ packaged @talonlabs/rift@X.Y.Z` and that the
demo exits successfully with its fake-tested labels and 3/3 zero-LLM regressions.

### 2. Build and audit the package

```bash
pnpm pack:cli
TARBALL="$PWD/apps/cli/dist/talonlabs-rift-$VERSION.tgz"
tar -tzf "$TARBALL"
sha256sum "$TARBALL"
```

- [ ] Inspect the generated `apps/cli/dist/package/package.json`:
  - `name` is `@talonlabs/rift` and `version` matches the release.
  - `bin.rift` is `dist/rift.mjs`, and that file is executable.
  - `license` is `MIT`, `engines.node` is `>=20`, and
    `publishConfig.access` is `public`.
  - Repository, homepage, and issue URLs point to `talonlabs/rift`.
  - There are no runtime dependencies; workspace packages are bundled.
- [ ] Confirm the tarball contains the README, MIT license, templates,
  demo-shop assets, and demo fixtures.
- [ ] Confirm the tarball excludes source files, tests, `node_modules`,
  Git metadata, environment files, credentials, runtime evidence, and source maps.
- [ ] Record the tarball size and SHA-256. If rebuilding changes the archive
  hash, compare the file list, manifest, and extracted `dist/rift.mjs`;
  archive metadata can differ between operating systems and npm versions.

Install the audited tarball into a fresh prefix and test it outside the repository:

```bash
npm install --global --prefix "$TMP/prefix" "$TARBALL" --no-audit --no-fund
cd "$TMP"
export PATH="$TMP/prefix/bin:$PATH"
rift --version
rift doctor --json
rift demo "$TMP/local-demo"
rift validate "$TMP/local-demo" --quiet
rift doctor --project "$TMP/local-demo" --json
rift init "$TMP/my-tests" --name my-project
rift validate "$TMP/my-tests" --quiet
```

Return to the repository root before continuing.

### 3. Publish to npm

- [ ] Confirm that the publishing account has access to the `talonlabs` npm
  organization and that two-factor authentication is enabled. Keep credentials
  in the npm credential store; never put them in the repository or release notes.

```bash
npm login --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
npm org ls talonlabs --registry=https://registry.npmjs.org/
```

- [ ] Run a dry run against the audited tarball, then publish that same tarball
  after approval:

```bash
npm publish --dry-run "$TARBALL" --access public --registry=https://registry.npmjs.org/
npm publish "$TARBALL" --access public --registry=https://registry.npmjs.org/
```

Publish only the generated tarball. Do not publish `apps/cli/` directly:
its workspace manifest is private and uses `workspace:*` dependencies.

### 4. Verify public npm access

From a directory outside the repository, use an empty npm configuration and a
fresh cache so that existing credentials cannot mask restricted access:

```bash
(
cd "$TMP"
export npm_config_userconfig=/dev/null
export npm_config_cache="$TMP/anonymous-npm-cache"
export npm_config_registry=https://registry.npmjs.org/

npm view "@talonlabs/rift@$VERSION" name version dist-tags dist.tarball dist.integrity
npx --yes "@talonlabs/rift@$VERSION" --version
npx --yes "@talonlabs/rift@$VERSION" doctor --json
npx --yes "@talonlabs/rift@$VERSION" demo "$TMP/npm-demo"
npx --yes "@talonlabs/rift@$VERSION" validate "$TMP/npm-demo" --quiet
)
```

- [ ] Confirm the registry version and `latest` tag, download the published
  tarball, and compare its integrity with the registry metadata.
- [ ] Confirm the demo exits successfully, retains its fake-tested labels,
  and writes `demo-summary.json` and regression evidence.

### 5. Create the GitHub Release

After npm verification, return to the repository root and check out the exact
commit used to build the published package. Prepare release notes describing
the changes, installation commands, and known limitations.

```bash
git tag -a "v$VERSION" -m "RIFT v$VERSION"
git push origin "v$VERSION"
gh release create "v$VERSION" --repo talonlabs/rift \
  --verify-tag --title "RIFT v$VERSION" --notes-file "$TMP/release-notes.md"
```

If the tag already exists, verify that it points to the released commit instead
of moving it. Optionally attach the audited tarball to the GitHub Release.

### 6. Post-release and rollback

- [ ] Update this document, the README, and
  [verification status](status.md) with the published version and verified evidence.
- [ ] Record release verification in `docs/acceptance/` if additional evidence
  should be retained.
- [ ] If a release is broken, prefer deprecating it and publishing a fixed
  patch version:

```bash
npm deprecate "@talonlabs/rift@$VERSION" "<reason>" --registry=https://registry.npmjs.org/
```

Use `npm unpublish` only when necessary, within npm's policy and time limits,
and only by a package owner. Update the corresponding GitHub Release notes to
direct users to the fixed version.
