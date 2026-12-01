# @edgar/runtime

Agent sessions: the port each coding-agent runtime fills, the sandbox unit, the model proxy, the guard and transcripts. `edgard` and the engine use it to run a session. `host/` holds the root launcher.

## What it exports

- The runtime port: `defineRuntime`, `runtimeOf`, and the types `Runtime`, `SessionSpec`, `TurnInput` and `TurnOutcome`.
- The built-in runtime: `edgarRuntime` and `runTurn`.
- The sandbox unit: `sessionUnit`, `slots` and `gitPort`.
- The model proxy: `startProxy` and `proxyHandler`.
- The guard: `startGuard` and `askGuard`.
- Transcripts: `writeEvent`, `redactor` and `spillOutput`.
- Member credentials and cost: `storeCredential`, `listCredentials`, `costOf` and `priceAt`.
- `errors`, its error catalog.
- `@edgar/runtime/conformance`: `conformance`, the shared test suite each runtime extension runs.

## Depends on

- Uses `@edgar/core` and `@edgar/database`, with `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/engine`, `@edgar/doctor`, `@edgar/cli`, `@edgar/edgard`, `@edgar/extension-claude-code`, `@edgar/extension-claude-sdk` and `@edgar/extension-codex`.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgarruntime).

## Test it

```bash
bun run --cwd packages/runtime test
bun run --cwd packages/runtime check
bun run --cwd packages/runtime test:database
```

`test:database` needs `EDGAR_DATABASE_OWNER_URL` and the database from [`compose.yaml`](../../compose.yaml).

## Read more

- [Sessions and the sandbox](../../docs/concepts/sessions-and-sandbox.md)
- [Self-hosting: agent sessions](../../docs/operating/self-hosting.md#4-agent-sessions)
