# EDGAR self

The `edgar-self` extension turns EDGAR's own failed runs into incidents, so EDGAR can triage and fix its own bugs. It gives two capabilities:

- **logs**, EDGAR's failed runs as log lines, to read as evidence;
- a **feeder** that groups them into incidents, as work items.

## The smallest example

`edgar.config.ts`:

```ts
import { defineConfig } from '@edgar/core';
import { edgarSelf } from '@edgar/extension-edgar-self';

export default defineConfig({
  extensions: [edgarSelf()],
});
```

`projects/edgar/edgar.toml`, the project that holds EDGAR's own repository:

```toml
[[feeders]]
mount = "edgar-self"
workflow = "card.to-pr"
```

## Options

| Option     | Default | Meaning                                  |
| ---------- | ------- | ---------------------------------------- |
| `dailyCap` | `5`     | The most new incidents a day, 1 to 1000. |

## Environment

None. The extension reaches no network.

## What it reads

A run counts when it failed and its failure kind is `internal`: a bug in EDGAR or in an extension, such as an answer EDGAR cannot read or a status no mapping table knows. Expected failures, such as a refused token or a service that did not answer, never count. A run counts once it ended at least a minute ago, so a run that committed late is not skipped. A new feed starts at the newest failure and raises none from before.

`edgard` reads these runs from its own database and gives them only to mounts of this extension.

## What it does

- One line per failed run: the workflow and its last failed step, such as `card.to-pr/verify`, then the error code and the message. The message is fenced as untrusted, since it can quote a vendor's answer.
- Lines with the same workflow, step and code are one incident while they keep coming within 60 minutes. The incident counts them.
- An incident closes once 60 minutes pass with no new occurrence.
- At most `dailyCap` new incidents a day; the rest are logged as dropped.

## It never feeds on itself

A run that a feed of this mount started never counts, nor its retries, nor the runs that revise it. So an incident run that fails does not raise a new incident.

## Let incidents open pull requests

An incident has no human author, so by default it starts a read-only run: EDGAR answers with a plan and changes no code. To let EDGAR open pull requests that fix itself, set `trust = "team"` on the feeder:

```toml
[[feeders]]
mount = "edgar-self"
workflow = "card.to-pr"
trust = "team"
```

A person still merges every pull request.

## Limits

- Name the feeder in one project only; each feed raises the same incidents.
- Engine pass failures are only logged, not stored, so they are not read.
- At most 12 incidents are tracked open at once. An incident that falls off that list is not closed.

## When something fails

| You see                                | What to do                                                                    |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `error_extension_failures_unavailable` | The mount does not run under `edgard`. Run it there.                          |
| `error_failure_cursor_invalid`         | The feed's saved position cannot be read. Reset the feed cursor.              |
| `error_database_*`                     | EDGAR could not read its database. See [Error codes](../reference/errors.md). |
