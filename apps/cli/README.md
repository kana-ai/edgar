# @edgar/cli

The `edgar` command line. People use it to create and check a workspace, and to call the API from a terminal.

## What it exports

Nothing to import. Its `bin` is `edgar` (`src/main.ts`), which `bun run edgar` at the root of the repository also runs.

- Local commands: `init`, `doctor`, `run demo`, `run card`, `events`, `guard` and `inspect tools`.
- API commands: one command for nearly every route in `@edgar/contracts`, such as `edgar runs list`. The routes with no command are listed in [the command reference](../../docs/reference/cli.md#routes-with-no-command).

## Depends on

- Uses `@edgar/configuration`, `@edgar/contracts`, `@edgar/core`, `@edgar/database`, `@edgar/doctor`, `@edgar/engine`, `@edgar/extensions`, `@edgar/generator` and `@edgar/runtime`, with `@edgar/typescript-config` for its TypeScript settings.
- No package depends on it.

## Errors

None.

## Test it

```bash
bun run --cwd apps/cli test
bun run --cwd apps/cli check
```

## Read more

- [Command line reference](../../docs/reference/cli.md)
- [Quickstart](../../docs/get-started/quickstart.md)
