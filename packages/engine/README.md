# @edgar/engine

Runs and their steps, retries, leases, the outbox, owed writes, feeds and the built-in `edgar.demo` workflow. `edgard` starts it in the `work` role, and workflows are written with it.

## What it exports

- Workflows and steps: `defineWorkflow`, `defineAgentStep`, `defineLocalStep`, `defineRemoteStep`, `defineWaitStep`, `builtInWorkflows` and `demoWorkflow`.
- Runs: `createRun`, `cancelRun`, `returnRun`, `moveRun`, `claimRuns` and `sendSignal`.
- The scheduler: `startEngine`, `engineIntervals`, `reap`, `adoptRuns`, `purgeExpired` and `notifyWake`.
- Delivery: `enqueue`, `drain`, `enqueueNotice`, `owe` and `resendOwed`.
- Feeds: `pollFeed`, `syncFeeds`, `serveCards` and `trustOf`.
- Budgets: `spendCapsOf` and `recordUsage`.
- `errors`, its error catalog.

## Depends on

- Uses `@edgar/core`, `@edgar/database` and `@edgar/runtime`, with `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/access`, `@edgar/cli`, `@edgar/edgard` and `@edgar/extension-workflows`.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgarengine).

## Test it

```bash
bun run --cwd packages/engine test
bun run --cwd packages/engine check
bun run --cwd packages/engine test:database
```

`test:database` needs `EDGAR_DATABASE_OWNER_URL` and the database from [`compose.yaml`](../../compose.yaml).

## Read more

- [Work items and runs](../../docs/concepts/work-items-and-runs.md)
- [Workflows](../../docs/concepts/workflows.md)
