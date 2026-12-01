# @edgar/contracts

The API routes table and the input and output schemas of each route. The server, the command line and the web console share it, so all three agree on the wire.

## What it exports

- The route table: `routes`, `RouteName`, `InputOf` and `OutputOf`.
- A typed client: `createClient`, `Client` and `ContractBreak`.
- Outcomes: `accepted`, `refused`, `outcomeOf`, `Refusal` and `refusalCodes`.
- Tools on `/mcp`: `toolListings` and `routeOfTool`.
- Wire schemas, such as `RunDetail`, `RunListItem`, `Timeline`, `Members` and `Settings`.
- Rules both server and console need, such as `declinedRun` and `timelineStateOf`.

## Depends on

- Uses `@edgar/core`, with `@edgar/typescript-config` for its TypeScript settings. It uses `@edgar/ui` only in a test, as a dev dependency.
- Used by `@edgar/cli`, `@edgar/edgard` and `@edgar/web`.

## Errors

None.

## Test it

```bash
bun run --cwd packages/contracts test
bun run --cwd packages/contracts check
```

## Read more

- [Command line reference: API commands](../../docs/reference/cli.md#api-commands)
