# @edgar/generator

`edgar init` and its presets. The command line uses it to write a new workspace folder.

## What it exports

- Writing a workspace: `writeWorkspace`, `workspaceFiles` and `GeneratedFile`.
- Presets: `starterPreset`, `findPreset`, `parsePresetFile`, and the types `Preset`, `PresetProject`, `PresetRepository` and `PresetExtension`.
- `errors`, its error catalog.

## Depends on

- Uses `@edgar/configuration`, `@edgar/core` and `@edgar/extensions`, with `@edgar/typescript-config` for its TypeScript settings. Its tests also use `@edgar/agents`, `@edgar/doctor` and `@edgar/extension-workflows`.
- Used by `@edgar/cli`.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgargenerator).

## Test it

```bash
bun run --cwd packages/generator test
bun run --cwd packages/generator check
```

## Read more

- [Command line reference: `edgar init`](../../docs/reference/cli.md#edgar-init)
- [Command line reference: preset files](../../docs/reference/cli.md#preset-files)
- [Quickstart: create a workspace](../../docs/get-started/quickstart.md#2-create-a-workspace)
