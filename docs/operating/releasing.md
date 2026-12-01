# Releasing

A release is a Git tag such as `v0.1.0`. When a maintainer pushes the tag, the release jobs of the [CI workflow](../../.github/workflows/ci.yml) run the checks, build EDGAR, publish a GitHub Release and publish the SDK and the extensions to npm.

## What a release holds

| File                                   | What it is                                                                                                                                                                                     |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edgar-<version>-linux-x64.tgz`        | EDGAR for Linux on x64. Built by `bun run release` on an x64 runner.                                                                                                                           |
| `edgar-<version>-linux-arm64.tgz`      | The same for Linux on arm64, built on an arm64 runner, since the web server ships native modules of the machine that builds it.                                                                |
| `edgar-core-<version>.tgz`             | The extension SDK, `@edgar/core`, as TypeScript sources for Bun. Packed by `bun run release packages` and published to npm as `@kana-ai/edgar-core`.                                           |
| `edgar-extension-<name>-<version>.tgz` | Each built-in extension that installs from the release alone, such as `@edgar/extension-linear`.                                                                                               |
| `edgar-<version>.cdx.json`             | A CycloneDX software bill of materials: every npm package `bun.lock` pins for production, by name, version and package URL, which the tarballs bundle. Development-only packages are left out. |
| `SHA256SUMS`                           | The SHA-256 checksum of each tarball and of the bill of materials.                                                                                                                             |
| Build provenance                       | A signed attestation for each tarball that says which workflow run and commit built it. GitHub stores it with the repository.                                                                  |
| Release notes                          | The section of [CHANGELOG.md](../../CHANGELOG.md) for that version.                                                                                                                            |

Each tarball holds `bin/edgar` and `bin/edgard` (compiled with `bun build --compile`, so they need no Bun on the machine), `web/` (the standalone web server), `host/` (the sandbox launcher files), `skills/` (EDGAR's own skills) and `VERSION` (the commit it was built from).

Every package in this repository is marked `private`, so it never publishes from the repository itself. The release packs the SDK and the extensions and publishes those tarballs to npm under the scope of the repository's owner, `@kana-ai`: `@edgar/core` as `@kana-ai/edgar-core`, `@edgar/extension-linear` as `@kana-ai/edgar-extension-linear`, and so on, each with [npm provenance](https://docs.npmjs.com/generating-provenance-statements) that names the workflow run and commit. There is no container image yet.

## Use the SDK from npm

A workspace that writes its own extensions installs the SDK and the extensions it builds on, at the version its EDGAR runs, under their `@edgar/*` names with an npm alias:

```json
{
  "dependencies": {
    "@edgar/core": "npm:@kana-ai/edgar-core@0.2.0",
    "@edgar/extension-github": "npm:@kana-ai/edgar-extension-github@0.2.0"
  }
}
```

The alias keeps every import `@edgar/*`. Each published `package.json` has the tag's version, pins its dependencies to the versions this release was tested with, and names its `@edgar/*` dependencies by the same alias at the same version. The packages hold TypeScript sources, for type checks and unit tests in Bun; add `@types/bun` to the workspace's development dependencies for the Bun and Node types they use. When EDGAR loads the workspace, it resolves every `@edgar/*` import to its own copy, so an extension always runs against the EDGAR that loads it. Use the same version as the EDGAR you run.

`v0.1.0` came out before npm publishing: install it from its release instead, such as `"@edgar/core": "https://github.com/kana-ai/edgar/releases/download/v0.1.0/edgar-core-0.1.0.tgz"`.

The packed set is `@edgar/core` and every built-in extension whose `@edgar/*` dependencies are packed too: the ones a workspace can import, as [Extensions](../concepts/extensions.md#extensions-that-ship-with-edgar) lists them. The agent adapters `claude-code`, `claude-sdk` and `codex` build on the server's runtime, so they are not packed.

## Build a release by hand

The workflow runs these for you. To try them on your own machine:

| Command                     | What it does                                                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `bun run release`           | Builds the tarball for the Linux machine it runs on, x64 or arm64, and refuses any other platform (`error_release_platform`). |
| `bun run release packages`  | Packs the SDK and the extensions. It needs `TAG`, the release tag such as `v1.2.3`, and `GITHUB_REPOSITORY`, as `owner/name`. |
| `bun run release changelog` | Moves the `changes/` entries into `CHANGELOG.md`, as step 2 below says.                                                       |

Their error codes are in [Error codes](../reference/errors.md#release-tool-toolsrelease).

## Cut a release

1. **Pick the version.** Versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The packages carry no version number of their own: the tag and the changelog are the version.
2. **Write the changelog.** Run `bun run release changelog 0.1.0` with the version. It puts the entries under `## [Unreleased]` and every file under `changes/` into a new `## [0.1.0] - 2026-12-01` section with today's date, sorted by section, below an empty `## [Unreleased]`, and deletes those files. It refuses a version that is already in the changelog, a change file whose first line names no section, and a release with nothing in it. The workflow refuses a tag whose version has no section, or an empty one.
3. **Merge it.** Open a pull request with the changelog change and merge it into `main` once CI passes.
4. **Tag the merged commit and push the tag:**

   ```bash
   git switch main
   git pull --ff-only
   git tag -s v0.1.0 -m "EDGAR v0.1.0"
   git push origin v0.1.0
   ```

5. **Watch the workflow.** It reads the notes, runs the CI checks and the audit job, builds both tarballs, and packs the SDK and the extensions.
6. **Approve the publish jobs.** The jobs that publish run in the `release` environment, which waits for a maintainer to approve them. Approve them once the build jobs passed for the tag you pushed. The first writes `SHA256SUMS`, attests the tarballs and publishes the release. The second publishes the SDK and the extensions to npm with provenance. A package version already on npm is skipped, so the job can be run again after a failure.

When the workflow fails, fix the cause on `main` and cut the next patch version. Do not move a tag that was pushed. With immutable releases turned on in the repository settings, a published release, its assets and its tag cannot be changed.

Only tags that match `v<major>.<minor>.<patch>` start the release jobs. A tag ruleset lets only maintainers create, move or delete them.

## Check a download

```bash
sha256sum --check --ignore-missing SHA256SUMS
gh attestation verify edgar-0.1.0-linux-x64.tgz --repo kana-ai/edgar \
  --signer-workflow kana-ai/edgar/.github/workflows/ci.yml --source-ref refs/tags/v0.1.0
gh release verify-asset v0.1.0 edgar-0.1.0-linux-x64.tgz --repo kana-ai/edgar
```

The first command checks the file is whole. The second checks that the release workflow of this repository built it from the tag `v0.1.0`, on a GitHub-hosted runner. The third checks that the file is an asset of the immutable release `v0.1.0`. Run them with your own version and file name. A file that fails any of them did not come from this repository: do not run it, and report it as [SECURITY.md](../../SECURITY.md) says.
