# @edgar/agents

Loads `AGENT.md` and `SKILL.md` files, and holds run modes, memory and the orchestrator. `edgard` and the workflows use it to decide what an agent may do.

## What it exports

- Definitions: `parseAgent`, `AgentFrontmatter`, `loadRegistry`, `loadProjectSkills` and `syncPermanentAgents`.
- Skills: `loadSkills` and `SkillFrontmatter`.
- Run modes and gates: `runModes`, `resolveModes`, `effectiveTools`, `gatesFor` and `humanGates`.
- Memory: `recallMemories`, `captureMemory`, `acceptMemory` and `openAiEmbedder`.
- The orchestrator: `parseProposal`, `Proposal`, `dispose` and `stageMoves`.
- `errors`, its error catalog.

## Depends on

- Uses `@edgar/core` and `@edgar/database`, with `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/doctor`, `@edgar/edgard` and `@edgar/extension-workflows`. `@edgar/generator` uses it in tests only.

## Errors

[`src/error.ts`](src/error.ts). Every code is in [docs/reference/errors.md](../../docs/reference/errors.md#edgaragents).

## Test it

```bash
bun run --cwd packages/agents test
bun run --cwd packages/agents check
bun run --cwd packages/agents test:database
```

`test:database` needs `EDGAR_DATABASE_OWNER_URL` and the database from [`compose.yaml`](../../compose.yaml).

## Read more

- [Work items and runs: agents and skills](../../docs/concepts/work-items-and-runs.md#agents-and-skills)
- [Configuration: agents and skills](../../docs/reference/configuration.md#agents-and-skills)
- [Configuration: `[modes]`](../../docs/reference/configuration.md#modes)
