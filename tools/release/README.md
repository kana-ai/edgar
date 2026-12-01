# @edgar/release

The release tool. Maintainers use it to build a release and to write the changelog of a version.

## What it exports

Nothing to import. `bun run release` at the root of the repository runs `src/main.ts`:

- With no argument, it builds the release tarball of this checkout.
- `packages` builds the package tarballs of the release.
- `changelog <version>` moves the entries in `changes/` into `CHANGELOG.md` and deletes their files.

## Depends on

- Uses `@edgar/core`, with `@edgar/typescript-config` for its TypeScript settings.
- No package depends on it.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#release-tool-toolsrelease).

## Test it

```bash
bun run --cwd tools/release test
bun run --cwd tools/release check
```

## Read more

- [Releasing](../../docs/operating/releasing.md)
- [Cut a release](../../docs/operating/releasing.md#cut-a-release)
