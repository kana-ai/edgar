---
name: edgar-architecture
description: 'Load after edgar, before a change that crosses packages or adds a slot, pass, table or process role, or to decide where a rule lives. The layers, the process model, durability and boundaries. Not house style or slot contracts. Triggers: architecture, design, layer, boundary, worker, lease, pass.'
---

# EDGAR architecture

Reading order: 1. `edgar` → **2. `edgar-architecture`** → 3. `edgar-engineering` → 4. `edgar-extensions` → 5. `edgar-extension-authoring` → 6. `edgar-safety` → 7. `edgar-security` → 8. `edgar-debug-run`. Readers who only run EDGAR start at `edgar-quickstart`.

This skill says where things live and why. It holds no style rules: those are in `edgar-engineering`. Judge in this order: correctness, then security, then data safety, then performance, then simplicity.

## When to use

- Before a change that touches more than one package.
- Before you add a capability slot, an engine pass, a table, an HTTP route, a process role or a new package.
- When you are about to write the same rule in a second place, and must choose the one place it belongs.
- When a review asks "why is this here?".

## Procedure

1. Name the layer each part of your change belongs to, with the table in [The layers](#the-layers). If one part fits two layers, it is two parts.
2. Check the dependency direction: a package may import only from the layers below it. Draw the new import before you write it.
3. Find the one place each rule lives (see [Where a rule lives](#where-a-rule-lives)). If the rule already exists, call it; never copy it.
4. For anything that runs on a timer or claims work, read [The process model](#the-process-model) and copy the nearest existing pass.
5. For anything that writes, read [Durability](#durability) and then `edgar-safety`.
6. Write down what crosses each boundary you touch: the type, who parses it, and what never crosses it.

## The layers

Lowest first. A package imports from its own layer or the layers listed above it, never from a layer below it.

| Layer                 | Packages                                                                    | Owns                                                                                                                                                                     |
| --------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Core               | `packages/core`                                                             | `Result`, problems, ids and brands, `Secret`, the egress guard, `fanOut`, and every **port**: the interfaces extensions fill (feeder, tracker, forge, secrets, schedule) |
| 2. Shapes and storage | `packages/contracts`, `packages/database`, `packages/configuration`         | the HTTP wire schemas and route table; migrations and transactions; parsing `edgar.toml`, `edgar.config.ts` and the environment                                          |
| 3. Mechanisms         | `packages/runtime`, `packages/agents`, `packages/access`, `packages/engine` | sessions and the sandbox; agent definitions; sign-in and roles; runs, steps, leases, feeds, the outbox, owed writes                                                      |
| 4. Behaviour          | `extensions/*`                                                              | each vendor (GitHub, Linear, Slack, Google, coding-agent runtimes) and the workflows (`extensions/workflows`)                                                            |
| 5. Assembly           | `packages/extensions`, `packages/doctor`, `packages/generator`              | the built-in registry, the health checks, `edgar init`                                                                                                                   |
| 6. Programs           | `apps/edgard`, `apps/cli`, `apps/web` (with `packages/ui`)                  | the daemon, the `edgar` command, the web console                                                                                                                         |

What the table means in practice:

- **Core knows no vendor and no table.** A port in core is shaped by what EDGAR needs, never by one vendor's API. `SecretStore.read(name, signal)` fits an environment, Secret Manager and a vault alike.
- **A vendor extension imports `@edgar/core`, and never the database, the engine or the agents.** A coding-agent runtime also imports `@edgar/runtime`, and an extension may reuse one export of a sibling vendor extension rather than copy it: Secret Manager takes its Google token from `tokenSource` in `google-cloud-logging`, and Vanta its GitHub credential from `github`. Only `extensions/workflows` imports the engine, because workflows are engine steps. That keeps every vendor extension testable with a fake fetcher and publishable on its own.
- **The engine never imports an extension.** It receives mounted ports at start (the feeders, trackers, forges, schedules by mount id) and calls them through core's interfaces.
- **The web console never touches the database or the engine.** It reads and writes through `@edgar/contracts`, the same API the `edgar` command uses. A rule the console shows must come from the server or from contracts, never be worked out a second time in the browser (see [Where a rule lives](#where-a-rule-lives)).
- **Apps assemble.** `apps/edgard` builds contexts, mounts extensions, starts passes and serves routes. Logic that decides something belongs in a lower layer, where it can be unit-tested without a process.

## Where a rule lives

A rule lives in exactly one place, and every reader calls it. Two copies of a rule drift, and the drift shows up as two screens that disagree about the same run.

| Kind of rule                                           | Its one place                                                                  | Example                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| How a workspace-wide capability is chosen among mounts | a `workspace*` function in core                                                | `workspaceSecrets` (`packages/core/src/secrets/workspace.ts`), `workspaceMembership` |
| What a run's state and failure code mean to a person   | a function in `packages/contracts` that both the server and the console import | `declinedRun(state, failureCode)` in `packages/contracts/src/wire/runs.ts`           |
| What a value may look like on the wire                 | its zod schema in `packages/contracts`                                         | `Releases` in `packages/contracts/src/wire/releases.ts`                              |
| What a value may look like in configuration            | its zod schema in `packages/configuration/src/schema/`                         | `[[feeders]]` keys in `files.ts`                                                     |
| Who may call a route                                   | the route table's least role, enforced by `authorize`                          | `packages/access/src/scope/authorize.ts`                                             |
| How a vendor's failure is classified                   | that vendor's one mapping table                                                | `extensions/github/src/client/mapping.ts`                                            |
| How a slot is checked when a mount is built            | the slot's zod port in `packages/core/src/extension/checks.ts`                 | `schedule: { everyMinutes, run }`                                                    |

Why this matters, from real defects:

- A new reading of a run ("declined") was added on the server's list but not in the console's run page. The list said Declined and the page said Stopped. The fix moved the rule into contracts and made both import it.
- A value was widened in one schema (a commit may be a short id) but not in the HTTP output schema it later flowed through. The route then failed its output check for good. When you widen what a value may be, follow it through **every** schema it reaches: configuration, database row parsing, wire output and the console's own parsing.

## The process model

`edgard` runs in one of four roles (`apps/edgard/src/process/roles.ts`): `serve` (the HTTP API and `/mcp`), `work` (the engine), `all` (both), or `workers`, which only prints how many worker processes `[workers] processes` resolves to. A host usually runs several `work` processes (`[workers] processes`, `auto` by default) and they share one Postgres. Nothing is shared in memory between processes, so every coordination goes through the database.

The engine of one process runs passes (`packages/engine/src/scheduler/loop.ts`), each on its own interval:

| Pass        | What it does                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `claim`     | claims ready runs into this worker's free slots, then holds each under a lease                  |
| `reap`      | puts back runs whose lease ran out, so a crashed worker's runs continue elsewhere               |
| `adopt`     | moves runs a deploy stranded onto the new definition, or fails one whose steps no longer fit it |
| `wake`      | wakes runs whose wait is over (a timer, a signal, an answer)                                    |
| `outbox`    | delivers notices, once per subscriber, in order within a lane                                   |
| `owed`      | delivers owed writes to trackers, oldest unsettled write of a target first                      |
| `retention` | deletes finished runs older than the workspace's retention, in bounded batches                  |
| `daily`     | the day's summary, silent-feed notices, and pausing feeders whose cards keep changing nothing   |

Beside the engine, `edgard` starts the feed poll loop and the extension `schedule` loop (`apps/edgard/src/process/loops.ts`).

The rules every pass follows:

- **Claim with `FOR UPDATE SKIP LOCKED` and push `due_at` forward in the same statement.** Two workers never take the same row, and a row a worker is holding is skipped, not waited on. Copy `claimFeed` (`packages/engine/src/feeds/claim.ts`) or the schedule claim (`packages/engine/src/schedule/run.ts`).
- **Hold a run under a lease.** A lease lasts 30 seconds and is renewed when a third remains (`packages/engine/src/store/leases.ts`). Every write a holder makes is fenced by the lease's epoch and token, so a worker that lost its lease writes nothing.
- **Wake by notification, fall back to a timer.** A transaction that queues work sends `pg_notify('edgar_wake')` when it commits (`packages/engine/src/scheduler/wake.ts`), so an idle worker claims it at once. Every pass still runs on its timer, so a lost notification costs seconds, never a run.
- **A pass is bounded.** It handles at most a fixed number of rows per transaction and a fixed number of transactions per pass, then yields. An unbounded pass holds locks and starves the others.
- **A pass that fails returns its failure as a value.** The loop logs it by code and runs again at the next interval. A pass that throws is a bug, and the process exits so its supervisor restarts it.
- **A once-a-day effect is idempotent.** A daily pass may run on every worker. Its effects are keyed (an outbox dedupe key, a status that is already set), so the second worker finds nothing left to do.

## Durability

- **Every state change is one transaction with its journal line.** A step's result is stored before the next step starts.
- **No outside call runs inside a transaction.** A remote step commits its intent, makes the call, then commits the outcome (`packages/engine/src/steps/remote.ts`). The rules for retrying a call that may have landed are in `edgar-safety`.
- **Outward effects go through the outbox or owed writes**, never a direct call from a handler. A handler that posts to chat directly loses the post on a crash and repeats it on a retry.
- **What a pass remembers between runs must survive retention.** Retention deletes finished runs. A pass that keys "where I stopped" by a run id loses its place once that run is deleted. Key it by a value that outlives the run, such as a time, as the feeder pause does with its notice key.
- **Configuration is read at start.** A mount's variables come from the environment when `edgard` starts. State that must change while the process runs belongs in the database (`context.state` for an extension, a table for the engine).

## What never crosses a boundary

- **A secret value.** It stays a `Secret` from the moment it is parsed until the one call that needs it. It is never in a `Problem`, a log line, a notice, a URL, a database row or a wire answer, not even in part.
- **Outside text as an instruction.** Card titles, comments, logs and vendor messages are `UntrustedText` from the moment they are read. They reach a model only as fenced data (`edgar-safety`).
- **A vendor's shape.** A vendor's JSON is parsed inside its extension and leaves as core's types. The engine never sees a GitHub field name.
- **A database row on the wire.** A handler maps rows to the contract's schema, and the pipeline parses the output against the route table before it answers.
- **A thrown error across a port.** A port method returns a `Result`. An extension that throws for an expected failure turns a vendor's bad day into a crashed worker.

## Good versus bad

A rule both screens need, in `packages/contracts/src/wire/runs.ts`:

```ts
export function declinedRun(state: RunState, failureCode: string | null | undefined): boolean {
  return state === 'cancelled' && failureCode != null && declinedCodes.has(failureCode);
}
```

- Good: the server's `outcomeOf` and the console's `shownStateOf` both call `declinedRun`.
- Bad: the server checks two codes and the console checks one, and a review finds the run page and the list disagree.

A new periodic job:

- Good: a pass in `packages/engine` that claims with `SKIP LOCKED`, keeps its effects keyed, is bounded per pass and returns a `Result`; or, for an extension, a `schedule` capability the engine runs once per period across all workers.
- Bad: a host timer outside EDGAR that writes a file several workers lock and read. It needs its own install step, fails silently when the host changes, and nothing in `edgar doctor` sees it.

An extension that needs a database:

- Good: `context.state`, a versioned key-value store per mount.
- Bad: importing `@edgar/database` from an extension.

## Checks before finishing

- [ ] No new import reaches into a layer below its own, and no vendor extension imports the database, the engine or the agents.
- [ ] Each rule you added or changed lives in one place, and every reader calls it (grep every reader of a changed code or value).
- [ ] A widened value is accepted by every schema it flows through, wire output included.
- [ ] A new pass claims with `SKIP LOCKED`, is bounded, returns a `Result`, and its effects are keyed so two workers running it is harmless.
- [ ] Nothing a pass remembers depends on a row retention may delete.
- [ ] No secret, outside instruction, vendor shape, raw row or throw crosses a boundary.

## Output shape

For a design: the layer of each part, the new imports (from → to), the one place each rule lives, what crosses each boundary and who parses it, and the pass or claim it copies. For a review: findings in the `edgar-engineering` review shape, each naming the boundary it breaks.

Next: `edgar-engineering`.
