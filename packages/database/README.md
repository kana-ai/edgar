# @edgar/database

Migrations, table types, connections, transactions and the application role's login. Every package that stores data uses it.

## What it exports

- Migrations: `migrations`, `migrateToLatest`, `migrateDown`, `openMigrationDatabase` and `provisionApplicationLogin`.
- Connections: `createDatabase`, `withConnection`, `parseDatabaseURL` and `validateDatabase`.
- Transactions: `transaction` and `read`.
- Rows: the table types from `tables/`, and row parsers such as `runRow`, `stepRow` and `parseRow`.
- Failures: `mapDatabaseFailure`, and `errors`, its error catalog.
- `@edgar/database/harness`: `freshDatabase`, `race`, `runStatement` and `asOwner`, for database tests. A fresh database signs in as a login of `edgar_application`, as the server does; `asOwner` runs setup only the owner may run.

## Depends on

- Uses `@edgar/core`, with `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/access`, `@edgar/agents`, `@edgar/doctor`, `@edgar/engine`, `@edgar/runtime`, `@edgar/cli` and `@edgar/edgard`. `@edgar/extension-workflows` uses it in tests only.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgardatabase).

## Test it

```bash
bun run --cwd packages/database test
bun run --cwd packages/database check
bun run --cwd packages/database test:database
```

`test:database` needs `EDGAR_DATABASE_OWNER_URL` and the database from [`compose.yaml`](../../compose.yaml).

After you add a migration, `bun run --cwd packages/database database:drift` proves the committed table types match the migrations.

## Read more

- [Self-hosting: the database](../../docs/operating/self-hosting.md#2-the-database)
- [Upgrades](../../docs/operating/upgrades.md)
