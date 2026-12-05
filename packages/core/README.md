# @edgar/core

The base every other package builds on: results and problems, ids, secrets, outside text, and the ports extensions fill. Every extension and almost every package imports it.

## What it exports

- Results and problems: `ok`, `err`, `Result`, `problem`, `Problem`, `ErrorCatalog`, `fromPromise` and `fromThrowing`.
- Extensions: `defineExtension`, `defineConfig`, `ExtensionDefinition`, `capabilityProblems` and `guardedFetch`.
- Ports: `Feeder`, `Tracker`, `Forge`, `Notifier`, `Schedule`, `SecretStore` and `MembershipGate`.
- Secrets: `Secret`, `secret`, `environmentSecrets` and `workspaceSecrets`.
- Outside text: `untrusted`, `fence` and `UntrustedText`.
- Ids: `runId`, `projectId`, `sessionId` and the other branded ids, with `Brand`.
- Outside calls and concurrency: `providerError`, `MappingRow`, `fanOut`, `keyedCall`, and `inBackground` with `isBackground`, which mark a signal's calls as background work.

## Depends on

- Uses no other `@edgar/*` package, only `@edgar/typescript-config` for its TypeScript settings.
- Used by every extension, by `@edgar/cli`, `@edgar/edgard`, `@edgar/docs` and `@edgar/release`, and by every package in `packages/` except `@edgar/ui`.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgarcore).

## Test it

```bash
bun run --cwd packages/core test
bun run --cwd packages/core check
```

## Read more

- [Extensions](../../docs/concepts/extensions.md)
- [Writing an extension](../../docs/guides/writing-an-extension.md)
- [Error codes](../../docs/reference/errors.md)
