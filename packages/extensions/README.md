# @edgar/extensions

The registry of the extensions that ship with EDGAR, and how a workspace's `@edgar/*` imports resolve to the running EDGAR. The loader of `edgar.config.ts` is in `@edgar/configuration`.

## What it exports

- `builtInExtensions`, `builtInNames`, `BuiltInExtension` and `BuiltInName`: the built-in registry.
- `resolveHostModule`: resolves a workspace's `@edgar/*` import to the running EDGAR.

## Depends on

- Uses `@edgar/configuration` and `@edgar/core`, with `@edgar/typescript-config` for its TypeScript settings.
- Uses every vendor extension in `extensions/`: aikido, claude-code, claude-sdk, codex, docker, edgar-self, email, github, google-cloud-logging, google-cloud-secret-manager, google-iap, linear, screenshots, slack, uptimerobot and vanta.
- Used by `@edgar/cli`, `@edgar/edgard` and `@edgar/generator`.

## Errors

None.

## Test it

```bash
bun run --cwd packages/extensions test
bun run --cwd packages/extensions check
```

## Read more

- [Extensions that ship with EDGAR](../../docs/concepts/extensions.md#extensions-that-ship-with-edgar)
- [Configuration: `edgar.config.ts`](../../docs/reference/configuration.md#edgarconfigts)
