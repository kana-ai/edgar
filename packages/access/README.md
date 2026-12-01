# @edgar/access

Roles, grants and who may do what. `edgard` uses it to find the caller of each request and to check the route's least role.

## What it exports

- Authorization: `authorize`, `Scope`, `Principal` and `Action`.
- The caller of a request: `resolveScope`, `withAccess` and `resolveMember`.
- Roles and grants: `rolesOf`, `holdsAnyRole`, `seedRoles` and `storedRoles`.
- Local and open scopes: `localScope`, `openScope` and `localEmail`.

## Depends on

- Uses `@edgar/configuration`, `@edgar/core`, `@edgar/database` and `@edgar/engine`, with `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/edgard`.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgaraccess).

## Test it

```bash
bun run --cwd packages/access test
bun run --cwd packages/access check
bun run --cwd packages/access test:database
```

`test:database` needs `EDGAR_DATABASE_OWNER_URL` and the database from [`compose.yaml`](../../compose.yaml).

## Read more

- [Configuration: `[access]`](../../docs/reference/configuration.md#access)
- [Security model](../../docs/concepts/security-model.md)
