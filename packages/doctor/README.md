# @edgar/doctor

The checks behind `edgar doctor`. The command line runs them on demand, and `edgard` runs them before it starts.

## What it exports

- The report: `runDoctor`, `formatReport`, `DoctorReport` and `Check`.
- Checks: `checkWorkspace`, `checkDatabase`, `checkApplicationDatabase`, `checkConnections` and `checkAgents`.
- Sizing: `connectionBudget`, `workerPoolSize` and `databaseURLs`.
- `errors`, its error catalog.

## Depends on

- Uses `@edgar/agents`, `@edgar/configuration`, `@edgar/core`, `@edgar/database` and `@edgar/runtime`, with `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/cli` and `@edgar/edgard`. `@edgar/generator` uses it in tests only.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgardoctor).

## Test it

```bash
bun run --cwd packages/doctor test
bun run --cwd packages/doctor check
bun run --cwd packages/doctor test:database
```

`test:database` needs `EDGAR_DATABASE_OWNER_URL` and the database from [`compose.yaml`](../../compose.yaml).

## Read more

- [Command line reference: `edgar doctor`](../../docs/reference/cli.md#edgar-doctor)
- [Quickstart: check the workspace](../../docs/get-started/quickstart.md#5-check-the-workspace)
