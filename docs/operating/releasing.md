# Releasing

A release is a Git tag such as `v0.1.0`. When a maintainer pushes the tag, the release jobs of the [CI workflow](../../.github/workflows/ci.yml) run the checks, build EDGAR and publish a GitHub Release. No version has been published yet.

## What a release holds

| File                              | What it is                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `edgar-<version>-linux-x64.tgz`   | EDGAR for Linux on x64. Built by `bun run release` on an x64 runner.                                                            |
| `edgar-<version>-linux-arm64.tgz` | The same for Linux on arm64, built on an arm64 runner, since the web server ships native modules of the machine that builds it. |
| `SHA256SUMS`                      | The SHA-256 checksum of each tarball.                                                                                           |
| Build provenance                  | A signed attestation for each tarball that says which workflow run and commit built it. GitHub stores it with the repository.   |
| Release notes                     | The section of [CHANGELOG.md](../../CHANGELOG.md) for that version.                                                             |

Each tarball holds `bin/edgar` and `bin/edgard` (compiled with `bun build --compile`, so they need no Bun on the machine), `web/` (the standalone web server), `host/` (the sandbox launcher files), `skills/` (EDGAR's own skills) and `VERSION` (the commit it was built from).

Every package in this repository is marked `private`, so a release publishes nothing to npm. There is no container image yet.

## Cut a release

1. **Pick the version.** Versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The packages carry no version number of their own: the tag and the changelog are the version.
2. **Write the changelog.** In `CHANGELOG.md`, rename `## [Unreleased]` to `## [0.1.0] - 2026-12-01` with the version and today's date, and add a new, empty `## [Unreleased]` above it. The workflow refuses a tag whose version has no section, or an empty one.
3. **Merge it.** Open a pull request with the changelog change and merge it into `main` once CI passes.
4. **Tag the merged commit and push the tag:**

   ```bash
   git switch main
   git pull --ff-only
   git tag -s v0.1.0 -m "EDGAR v0.1.0"
   git push origin v0.1.0
   ```

5. **Watch the workflow.** It reads the notes, runs the CI checks, builds both tarballs, writes `SHA256SUMS`, attests the tarballs and publishes the release. When it fails, fix the cause on `main` and cut the next patch version. Do not move a tag that was pushed.

Only tags that match `v<major>.<minor>.<patch>` start the release jobs. Limit who may push them with a tag ruleset in the repository settings.

## Check a download

```bash
sha256sum --check --ignore-missing SHA256SUMS
gh attestation verify edgar-0.1.0-linux-x64.tgz --repo kana-ai/edgar
```

The first command checks the file is whole. The second checks that this repository's release workflow built it.
