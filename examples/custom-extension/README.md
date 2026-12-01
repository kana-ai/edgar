# A custom extension

This example writes a small extension of your own and mounts it from a workspace. The extension reads a status page:

- its **feeder** turns each incident into a work item;
- its **tool**, `open_incidents`, lists the incidents that are not resolved yet. Agents cannot call extension tools yet; the tool is here to show the shape.

All the code is here, about 200 lines. It passes `edgar doctor` and type-checks against `@edgar/core`.

## What is in this folder

```text
custom-extension/
├── edgar.toml                     # workspace and one admin
├── edgar.config.ts                # mounts statusPage()
├── package.json                   # zod, which the extension imports
├── projects/website/edgar.toml    # a feeder on the status-page mount
└── extensions/status/
    ├── index.ts                   # defineExtension: options, hosts, feeder, tool
    ├── incidents.ts               # the read, its failure table, the feeder page
    └── error.ts                   # the extension's error catalog
```

## Step by step

### 1. Define the extension

`extensions/status/index.ts` calls `defineExtension` with:

- `name` and `version`;
- `options`: a strict zod object with one option, `path`, and a default. `.prefault({})` makes `statusPage()` work with no options and still fill in the default;
- `environment`: an empty object, since the page needs no token. An extension that needs one uses `secret` from `@edgar/core`;
- `hosts`: `status.example.com`, the only host its fetcher may reach;
- a `feeder` and one tool.

### 2. Read the outside world through the fetcher EDGAR gives

`incidents.ts` reads `https://status.example.com/api/incidents.json` with `context.fetch`. That fetcher allows only https to the declared hosts and never follows a redirect. Any other URL throws `FetchRefused`, which the extension reports as a bug in itself.

### 3. Return failures as values

Nothing throws for an expected failure. Each failure is a `ProviderError`: a problem from the extension's own catalog (`error.ts`), plus a retry state and how far the request got. One table maps HTTP statuses to codes. Only the rows listed there are `temporary`. Every other status is `permanent`.

| Status                     | Code                         | Retry                 |
| -------------------------- | ---------------------------- | --------------------- |
| 429, 500, 502, 503         | `error_status_unavailable`   | temporary             |
| any other failure status   | `error_status_rejected`      | permanent             |
| no answer                  | `error_status_unavailable`   | temporary             |
| a body that does not parse | `error_status_bad_answer`    | permanent             |
| a host it did not declare  | `error_status_fetch_refused` | permanent, never sent |

### 4. Keep outside text untrusted

The feeder wraps each incident's name and body with `untrusted()`. They reach a prompt only through `fence`, which marks them as data with no authority.

The incidents have no human author, so their runs are read-only: EDGAR may answer with a plan, but never changes code for them. See [Trust](../../docs/concepts/work-items-and-runs.md#trust).

### 5. Mount it

```ts
import { defineConfig } from '@edgar/core';
import { statusPage } from './extensions/status/index';

export default defineConfig({
  extensions: [statusPage()],
});
```

EDGAR points `@edgar/core` at its own copy when it loads `edgar.config.ts`. Any other import, here `zod`, must be installed in the workspace.

EDGAR checks the tool when it loads the mount, and names it `status-page__open_incidents`: the mount id, two underscores, and the tool name. Handing extension tools to agent sessions is not built yet, so no agent calls it today.

## Try it

1. Copy this folder out of the repository, to `$HOME/status-demo`.
2. In that folder, run `bun install` to get `zod`.
3. Write `.env`, mode 600, with the two database URLs.
4. From the root of the repository, run `bun run edgar doctor "$HOME/status-demo"`. The extensions line reads `pass  extensions  status-page 0.1.0`.

The feeder names `card.to-pr`, so only a worker with agent sessions polls it.

## Read more

- [Writing an extension](../../docs/guides/writing-an-extension.md)
- [Extensions](../../docs/concepts/extensions.md)
