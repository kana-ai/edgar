# @edgar/edgard

The `edgard` server. It serves the HTTP API, `/mcp`, its OAuth endpoints and `/health`, and runs the engine, the feeds, the model proxy and agent sessions.

## What it exports

Nothing to import. `bun run edgard <role>` at the root of the repository runs `src/main.ts`. The roles, from `src/process/roles.ts`:

- `serve`: the HTTP API, `/mcp` and, when `EDGAR_PUBLIC_URL` and `EDGAR_WEB_URL` are set, the OAuth metadata and endpoints MCP clients connect with ([Connect an MCP client](../../docs/guides/mcp.md)).
- `work`: the engine.
- `all`: both. It is the default when no role is given, for one process on a laptop.
- `workers`: prints how many worker processes `[workers] processes` resolves to.

## Depends on

- Uses `@edgar/access`, `@edgar/agents`, `@edgar/configuration`, `@edgar/contracts`, `@edgar/core`, `@edgar/database`, `@edgar/doctor`, `@edgar/engine`, `@edgar/extensions` and `@edgar/runtime`, the extensions `@edgar/extension-github` and `@edgar/extension-workflows`, with `@edgar/typescript-config` for its TypeScript settings.
- No package depends on it.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgard-appsedgard).

## Test it

```bash
bun run --cwd apps/edgard test
bun run --cwd apps/edgard check
bun run --cwd apps/edgard test:database
```

`test:database` needs `EDGAR_DATABASE_OWNER_URL` and the database from [`compose.yaml`](../../compose.yaml).

## Read more

- [Self-hosting](../../docs/operating/self-hosting.md)
- [Configuration: `[workers]`](../../docs/reference/configuration.md#workers)
- [Environment: `edgard`](../../docs/reference/environment.md#edgard)
- [Sessions and the sandbox](../../docs/concepts/sessions-and-sandbox.md)
