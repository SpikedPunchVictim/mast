# Releasing `@spikedpunch/mast`

Releases are tag-driven. `.github/workflows/release.yml` builds, verifies, and publishes
on any `v*` tag — with one exception, described first because it only happens once.

## The first release must be published from a laptop

npm's **Trusted Publishing** is a trust relationship between an existing package and a
specific workflow file in a specific repository. The package must exist before it can be
configured, and the configuration must exist before CI can publish — so the first version
cannot come from CI.

```bash
# 1. Log in as the account that will own the package.
npm login

# 2. Publish. prepublishOnly runs the build, so dist/ cannot be stale or missing.
pnpm publish --access public
```

Then, once on npmjs.com:

**Package settings → Publishing access → Trusted Publisher**, and register:

| field | value |
|---|---|
| Provider | GitHub Actions |
| Organization / user | `SpikedPunchVictim` |
| Repository | `mast` |
| Workflow filename | `release.yml` |

There is **no `NPM_TOKEN`**, and there should not be one. The workflow's `id-token: write`
permission lets npm exchange a short-lived OIDC token for publish credentials and sign a
provenance attestation. A long-lived token in repository secrets is exactly what this
replaces — renaming `release.yml`, or moving the repository, breaks the trust relationship
and must be re-registered rather than worked around with a token.

## Every release after that

```bash
# 1. Bump the version. package.json is the single source — src/cli/version.ts reads it,
#    and package-identity.test.ts fails if they ever disagree.
npm version minor --no-git-tag-version     # or patch / major / 0.3.0

# 2. Commit and tag. The tag must match the version, or the workflow stops before
#    publishing rather than after building.
git commit -am "release: v$(node -p "require('./package.json').version")"
git tag "v$(node -p "require('./package.json').version")"
git push --follow-tags
```

The workflow then runs typecheck, lint, build, and the full suite, asserts the freshly
built binary reports the version being released, and publishes with provenance.

## Bumping the index schema

`CURRENT_SCHEMA_VERSION` in `src/store/config.ts` is independent of the package version.
Changing it makes every existing index invalid: `runIndex` discards derived state
and reindexes from scratch on the next `serve` or `index`.

That is the correct behaviour — the index is derived state and rebuilding is cheap
relative to serving wrong answers — but it is not free, and it is invisible to a user
running `pnpm up`. When a release bumps the schema:

- say so in the release notes, in terms of what the user will experience (a one-off
  reindex, and roughly how long for a large repository);
- and do **not** rely on `mast upgrade` to carry it. That check compares the schema of the
  binary the user is *running* with the schema their index was built under, so a user who
  has not upgraded yet is told nothing — the binary that would warn them is the one they do
  not have. It can only warn someone who upgraded first and ran it before serving, which is
  the wrong way round for the step that matters (D266). The release notes are the only
  channel that reaches a user before they upgrade, so the first bullet is the load-bearing
  one.

## Checklist

- [ ] `package.json` version bumped
- [ ] `CHANGELOG.md`: the `Unreleased` heading becomes the version and date, and its compare link
      ends at the new tag
- [ ] `pnpm audit --prod` reports nothing, or what it reports is understood
- [ ] The packed tarball (`pnpm pack`) installs in an empty folder and `mast index` works there, with npm and with a
      current pnpm, on macOS and in `node:24` containers (D398)
- [ ] `pnpm typecheck && pnpm lint && pnpm build && pnpm test` green locally
- [ ] Schema change, if any, called out in the release notes
- [ ] Tag matches the version exactly
- [ ] Trusted Publisher registered (first release only)
