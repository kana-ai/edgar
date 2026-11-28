# EDGAR self

Turns EDGAR's own failed runs into incidents, so EDGAR can triage and fix itself.

## What it gives

- **Logs:** EDGAR's failed runs whose failure is a bug (kind `internal`), one line per run. The line names the workflow and the last failed step, then the error code and message.
- **Feeder:** groups those lines by workflow, step and error code into one incident per kind, counts them, and closes an incident after 60 minutes with no new occurrence. At most `dailyCap` new incidents a day.

`edgard` reads the runs from its own database. It gives them only to a mount of this extension, and leaves out every run that a feed of this mount started, with its retries and revisions, so an incident run that fails never feeds itself.

## Options

| Option     | Default | What it is                               |
| ---------- | ------- | ---------------------------------------- |
| `dailyCap` | `5`     | The most new incidents a day, 1 to 1000. |

## Variables

None.

## Hosts

None.

## Mount it

```ts
import { defineConfig } from '@edgar/core';
import { edgarSelf } from '@edgar/extension-edgar-self';

export default defineConfig({
  extensions: [edgarSelf()],
});
```

Then name the feeder in the project that holds EDGAR's own repository; its incidents start runs there:

```toml
[[feeders]]
mount = "edgar-self"
workflow = "card.to-pr"
```

## Limits

- Name it in one project's feeders only; each feed raises the same incidents.
- A failure counts once it is a minute old, so a run that ended late is not skipped.
- Engine pass failures are only logged, not stored, so they are not read.
- At most 12 incidents are tracked open at once. An incident that falls off that list is not closed.

More: [EDGAR self guide](../../docs/guides/edgar-self.md).
