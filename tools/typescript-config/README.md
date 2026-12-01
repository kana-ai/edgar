# @edgar/typescript-config

The shared TypeScript settings, with every strict flag on. Every `tsconfig.json` in the repository extends one of its two files.

## What it exports

- `@edgar/typescript-config/base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly` and the other strict flags.
- `@edgar/typescript-config/react.json`: `base.json` with the DOM libraries and `react-jsx`, for `apps/web`, `packages/ui` and `packages/contracts`.

## Depends on

- Uses no other `@edgar/*` package.
- Every app, package, tool and extension uses it as a dev dependency.

## Errors

None.

## Test it

It has no scripts. `bun run check` at the root of the repository type-checks every package with these settings. Do not change a flag to make a check pass.

## Read more

- [Contributing: run the checks](../../CONTRIBUTING.md#run-the-checks)
