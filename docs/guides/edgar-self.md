# EDGAR self

The `edgar-self` extension turns EDGAR's own failed runs into incidents, so EDGAR can triage and fix its own bugs. It fills two slots: `logs`, EDGAR's failed runs as log lines to read as evidence, and a `feeder` that groups them into incidents, as work items.

## What it does

- A run counts when it failed and its failure kind is `internal`: a bug in EDGAR or in an extension, such as an answer EDGAR cannot read or a status no mapping table knows. A run that failed because a step could not read the input EDGAR stored for it (`error_step_input_invalid`) counts too. Expected failures, such as a refused token or a service that did not answer, never count.
- It writes one line per failed run: the workflow and its last failed step, such as `card.to-pr/verify`, then the error code and the message. The message is fenced as untrusted, since it can quote a vendor's answer.
- Lines with the same workflow, step and code are one incident while they keep coming within 60 minutes. The incident counts them.
- An incident closes once 60 minutes pass with no new occurrence.

`edgard` reads these runs from its own database and gives them only to mounts of this extension.

### It never feeds on itself

A run that a feed of this mount started never counts, nor its retries, nor the runs that revise it. So an incident run that fails does not raise a new incident.

## Before you start

You need a project that holds EDGAR's own repository, so its incidents have code to fix, unless you [only open tickets](#only-open-tickets). The extension needs no account and no token.

## Set it up

1. Mount the extension in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { edgarSelf } from '@edgar/extension-edgar-self';

   export default defineConfig({
     extensions: [edgarSelf()],
   });
   ```

2. Add a feeder to the project that holds EDGAR's own repository, such as `projects/edgar/edgar.toml`:

   ```toml
   [[feeders]]
   mount = "edgar-self"
   workflow = "card.to-pr"
   ```

3. Run `edgar doctor <workspace>`.

### Let incidents open pull requests

An incident has no human author, so by default it starts a read-only run: EDGAR answers with a plan and changes no code. To let EDGAR open pull requests that fix itself, set `trust = "team"` on the feeder:

```toml
[[feeders]]
mount = "edgar-self"
workflow = "card.to-pr"
trust = "team"
```

The feeder is machine-written, so `trust = "team"` is accepted. A person still merges every pull request. See [Configuration](../reference/configuration.md#feeders).

### Only open tickets

To have EDGAR open a ticket for each of its own bugs and leave it to a person, set no feeder. Add an `[[investigate]]` entry with `agent = false` to any project whose first repository is private:

```toml
[[investigate]]
source = "edgar-self"
tracker = "linear"
every_minutes = 360
agent = false
```

Each kind of bug gets one card with the `incident` label, assigned to nobody. A bug seen again while its card is open becomes a comment on it. No run works on the card and no agent reads it. See [`[[investigate]]`](../reference/configuration.md#investigate).

## Options

| Option     | Type   | Default | Allowed values                | What it does                  |
| ---------- | ------ | ------- | ----------------------------- | ----------------------------- |
| `dailyCap` | number | `5`     | A whole number from 1 to 1000 | The most new incidents a day. |

## Environment variables

None.

## Hosts it reaches

None. The extension reaches no network.

## Limits

- A run counts once it ended at least a minute ago, so a run that committed late is not skipped.
- One read takes at most 200 failed runs.
- A new feed starts at the newest failure and raises none from before.
- Past `dailyCap` new incidents in a day, the rest are logged as dropped.
- Name the feeder in one project only. Each feed raises the same incidents.
- Engine pass failures are only logged, not stored, so they are not read.
- At most 12 incidents are tracked open at once. An incident that falls off that list is not closed.

## Errors

The extension has no error catalog of its own. It returns these codes from EDGAR's core and engine:

| Code                                   | When                                      | Fix                                                             |
| -------------------------------------- | ----------------------------------------- | --------------------------------------------------------------- |
| `error_extension_failures_unavailable` | The mount does not run under `edgard`.    | Mount it in a workspace that `edgard` runs.                     |
| `error_failure_cursor_invalid`         | The feed's saved position cannot be read. | Reset the feed cursor. The next poll reads the newest failures. |
| `error_database_*`                     | EDGAR could not read its database.        | See the database codes.                                         |

`error_extension_failures_unavailable` lives in `packages/core/src/error.ts`, and `error_failure_cursor_invalid` in `packages/engine/src/error.ts`. Every code is in [Error codes](../reference/errors.md): see [@edgar/core](../reference/errors.md#edgarcore), [@edgar/engine](../reference/errors.md#edgarengine) and [@edgar/database](../reference/errors.md#edgardatabase).

## Troubleshooting

- **No incidents appear.** Only runs that failed with a bug count. A run that failed on a refused token or an outage is not a bug. Also check that the feeder names `mount = "edgar-self"`.
- **The same incident shows up in two projects.** Name the feeder in one project only.
- **Incidents start read-only runs.** Set `trust = "team"` on the feeder, as [above](#let-incidents-open-pull-requests).
- **An old incident never closes.** More than 12 were open at once, and it fell off the list. EDGAR no longer closes it; a person does.
