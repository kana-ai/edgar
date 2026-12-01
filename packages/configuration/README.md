# @edgar/configuration

The schemas and the loader of `edgar.toml`, project files, `edgar.config.ts` and environment variables. The apps and the assembly packages use it to read a workspace.

## What it exports

- Files: `WorkspaceFile`, `ProjectFile`, `loadWorkspace`, `parseTomlFile`, `Workspace` and `Project`.
- `edgar.config.ts`: `loadConfiguration`, `checkMounts` and `hostResolver`.
- Environment: `EdgarVariables`, `EdgarAddress` and `readWorkspaceEnvironment`.
- Defaults: `DEFAULT_PORT`, `DEFAULT_LIMITS` and `DEFAULT_RETENTION_DAYS`.
- Routing and forges: `routesOf`, `routingProblems` and `repositoryForge`.
- `@edgar/configuration/names`: `WorkspaceName`, `ProjectName`, `MountId`, `VariableName` and `nameRule`.
- `errors`, its error catalog.

## Depends on

- Uses `@edgar/core`, with `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/access`, `@edgar/doctor`, `@edgar/extensions`, `@edgar/generator`, `@edgar/cli`, `@edgar/edgard` and `@edgar/web`.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgarconfiguration).

## Test it

```bash
bun run --cwd packages/configuration test
bun run --cwd packages/configuration check
```

## Read more

- [Configuration reference](../../docs/reference/configuration.md)
- [Environment variables](../../docs/reference/environment.md)
