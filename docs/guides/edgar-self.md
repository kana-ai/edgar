# EDGAR self

The `edgar-self` extension turns EDGAR's own faults into incidents or tracker tickets, so EDGAR or a person can fix them. It fills two slots: `logs`, EDGAR's failed runs as log lines to read as evidence, and a `feeder` that groups them into incidents, as work items.

## What it does

- A run counts when it failed on EDGAR's own fault:
  - its failure kind is `internal`: a bug in EDGAR or in an extension, such as an answer EDGAR cannot read or a status no mapping table knows;
  - a step could not read the input EDGAR stored for it (`error_step_input_invalid`);
  - an agent's reply could not be read, even after EDGAR asked it again (`error_flow_answer_invalid`);
  - the agent runtime failed (an `error_runtime_*` code), unless it refused the key, refused access, or hit a money cap; a runtime rate limit counts once its retries ran out, as below;
  - an outside call failed after its retries ran out (retry state `exhausted`).
- A failure a retry may still clear (retry state `temporary`) never counts. A rate limit that later cleared failed no run, so it never counts either. Expected failures, such as a refused token, never count.
- It writes one line per failed run: the workflow and its last failed step, such as `card.to-pr/verify`, then the error code and the message. The message is fenced as untrusted, since it can quote a vendor's answer.
- Lines with the same workflow, step and code are one incident, whatever their messages say. The incident counts them. Most codes name their extension, such as `error_github_*`, but the stored failure does not, as [Limits](#limits) says.
- A fault the [register of known decisions](#known-decisions) names counts nowhere.
- An own fault is never posted to chat. It becomes a ticket or an incident, as below.

`edgard` reads these runs from its own database and gives them only to mounts of this extension.

### It never feeds on itself

A run that a feed of this mount started never counts, nor its retries, nor the runs that revise it. A run that works on a ticket this mount filed never counts either: EDGAR records each ticket it files, with the mount that found it, so a fault while EDGAR works on its own fault ticket files nothing, even when a person handed that ticket to EDGAR. A ticket's text carries no hidden marker. A ticket filed before EDGAR recorded its tickets is known by the hidden marker it still carries, which names the mount, and only its latest version counts, so a person who removes that marker makes its runs count again. A window run that reads this mount and fails, such as when the tracker cannot file, never counts either.

A ticket EDGAR filed never starts a run of its own, on any mount that reads it. To have EDGAR work one, a person assigns it to EDGAR's account; the tracker then names who handed it over, and EDGAR takes it as the team's. On a Linear feeder that reads only cards assigned to EDGAR (`assigned = "me"`), a comment asking EDGAR to take the ticket works too; on any other feeder, assign it. Deleting the ticket's hidden marker does not hand it over. Only a ticket filed so long ago that EDGAR no longer holds its filing is taken once its marker is deleted.

### Known decisions

Some faults are known and are not defects. List them in `knownDecisions`, by error code, by the key of a ticket EDGAR filed for the fault, such as `ENG-412`, or by incident fingerprint. A key names the incident of the ticket EDGAR filed under it, and of every other ticket it filed for that incident; it works for tickets whose key EDGAR recorded when it filed them. A listed fault is left out of the lines, so it files no ticket and raises no incident:

```ts
edgarSelf({ knownDecisions: ['error_runtime_timed_out', 'ENG-412', '0123456789abcdef'] });
```

### Crash breaker

Separately from this extension, every `edgard` worker counts its own process crashes: a worker that hit a bug marks the run it held as crashed before its process ends. When 4 worker processes crashed within 30 minutes, EDGAR pauses new work as `the server`, as `edgar pause` does. The admins hear of it once, through the paused health notice. Runs under way carry on, and `edgar resume` starts new work again. Crashes from before a resume are not counted again. A failed run is not a crash. One bad run that crashes every worker that takes it can trip the breaker on its own and pause all work in production; find it in the worker logs, cancel it, then run `edgar resume`.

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

To have EDGAR open a ticket for each of its own faults and leave it to a person, set no feeder. Add an `[[investigate]]` entry with `agent = false` to any project whose first repository is private:

```toml
[[investigate]]
source = "edgar-self"
tracker = "linear"
every_minutes = 360
agent = false
```

Each kind of fault gets one ticket with the `incident` label. A fault seen again while its ticket is open is counted, and the ticket gets at most one comment a day, saying how often it was seen since the last comment; later windows of that day only add to the count, which the next day's comment carries. So 900 runs that failed the same way make one ticket and one comment a day. Windows that file at the same moment file one at a time, so a fault never gets two tickets in a day. No run works on the ticket and no agent reads it.

The extension's options say where the tickets go:

```ts
edgarSelf({ dailyCap: 10, team: 'OPS', assignee: 'oncall@acme.example', label: 'edgar-fault' });
```

- `team` names the tracker team. Without it, the tracker picks; on Linear, that is the mount's first team.
- `assignee` names the person by email. Without it, a ticket is assigned to nobody.
- `label` adds one label beside `incident`.
- `dailyCap` is the most new tickets a day, by the window's day in UTC, for each tracker the source files on. Every project's `[[investigate]]` entry of the same source and tracker shares it. Comments on open tickets do not count. Past the cap, every new fault of that day goes onto one collector ticket instead, titled `edgar-self is unhealthy: more faults than the daily cap on <day>`, which lists each fault and how often it was seen. A later window of the same day only adds to its count, and the collector gets at most one comment a day, like any ticket.

See [`[[investigate]]`](../reference/configuration.md#investigate).

## Options

| Option           | Type     | Default | Allowed values                                     | What it does                                              |
| ---------------- | -------- | ------- | -------------------------------------------------- | --------------------------------------------------------- |
| `dailyCap`       | number   | `10`    | A whole number from 1 to 1000                      | The most new incidents, and the most new tickets, a day.  |
| `knownDecisions` | string[] | `[]`    | Up to 200 error codes, ticket keys or fingerprints | Faults that are known and not defects. They file nothing. |
| `team`           | string   | none    | A tracker team key, 1 to 100 characters            | The team a ticket goes to. Without it, the tracker picks. |
| `assignee`       | string   | none    | An email address                                   | The person a ticket is assigned to. Without it, nobody.   |
| `label`          | string   | none    | 1 to 200 characters                                | One more label a ticket wears, beside `incident`.         |

## Environment variables

None.

## Hosts it reaches

None. The extension reaches no network.

## Limits

- A run counts once it ended at least a minute ago, so a run that committed late is not skipped.
- One read takes at most 200 failed runs.
- A new feed starts at the newest failure and raises none from before.
- Past `dailyCap` new incidents in a day, the feeder logs the rest as dropped. Past `dailyCap` new tickets in a day, the rest go onto the day's collector ticket.
- A ticket is counted against the cap once it is queued, before the tracker files it.
- A count that came after the last comment of a fault's last day is never told, since no later comment carries it. A comment carries counts from at most 30 days back.
- The fingerprint holds the source mount, the workflow and step, and the code. A run's stored failure does not name the extension that raised it, so two extensions that share a code share an incident.
- The crash breaker counts only workers that marked their crash. A process killed from outside, such as by the system running out of memory, marks nothing and is not counted.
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

- **No incidents appear.** Only runs that failed on EDGAR's own fault count. A run that failed on a refused token, or on an outage a retry could still clear, is not one. Check `knownDecisions` too, and that the feeder names `mount = "edgar-self"`.
- **New tickets stop late in the day.** The day's `dailyCap` was reached. The rest are on the day's collector ticket.
- **New work paused by itself.** The crash breaker saw 4 worker crashes within 30 minutes. Read the worker logs, then run `edgar resume`.
- **The same incident shows up in two projects.** Name the feeder in one project only.
- **Incidents start read-only runs.** Set `trust = "team"` on the feeder, as [above](#let-incidents-open-pull-requests).
- **An old incident never closes.** More than 12 were open at once, and it fell off the list. EDGAR no longer closes it; a person does.
