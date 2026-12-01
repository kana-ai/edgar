# @edgar/docs

The docs checker. `bun run check` runs it, so the docs cannot drift from the code without a red check.

## What it exports

Nothing to import. `bun run --cwd tools/docs docs` runs `src/main.ts`, which reads every Markdown and source file Git knows of and checks that:

- every relative link and `#anchor` resolves, with anchors written as GitHub writes them;
- every code in each `src/error.ts` catalog has its exact row in [docs/reference/errors.md](../../docs/reference/errors.md), and every row has its code;
- every `EDGAR_` variable the source names is in [docs/reference/environment.md](../../docs/reference/environment.md).

It prints each problem with its file, line and fix, and exits with 1 when there is one.

## Depends on

- Uses `@edgar/core` and `zod`, with `@edgar/typescript-config` for its TypeScript settings.
- No package depends on it.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#docs-checker-toolsdocs).

## Test it

```bash
bun run --cwd tools/docs test
bun run --cwd tools/docs check
```

## Read more

- [Write docs](../../CONTRIBUTING.md#write-docs)
