# @edgar/web

The web console, a Next.js app. People use it to follow runs, chat, and manage agents, integrations, settings and usage, all through the `edgard` API.

## What it exports

Nothing to import. It runs with its Next.js scripts `dev`, `build` and `start`.

- Pages live in `src/app`: runs, chat, agents, errors, integrations, settings and usage, the screens of mounted extensions at `x/[mount]/[screen]`, and `authorize`, where a member allows an MCP client to connect with OAuth. `g/[id]` takes a link to an alert issue from the previous console to the newest run whose ticket is that id or ends in `:<id>`.
- It reads `EDGAR_API_ORIGIN` and `EDGAR_TIME_ZONE`.
- It never touches the database or the engine.

## Depends on

- Uses `@edgar/configuration`, `@edgar/contracts` and `@edgar/ui`, with `@edgar/typescript-config` for its TypeScript settings.
- No package depends on it.

## Errors

None.

## Test it

```bash
bun run --cwd apps/web test
bun run --cwd apps/web check
```

## Read more

- [Self-hosting: the web console](../../docs/operating/self-hosting.md#7-the-web-console)
- [Environment: web console](../../docs/reference/environment.md#web-console)
- [`@edgar/ui`](../../packages/ui/README.md)
