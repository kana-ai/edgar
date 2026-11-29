# Workflows

A workflow is a list of steps. The engine (`packages/engine`) runs it, one step at a time, and stores every result in Postgres.

Workflows are TypeScript code today. There is no workflow file format.

## The workflows that exist

| Workflow     | Where                                   | Loaded by `edgard`                                                                                                                                                                                                                                 |
| ------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edgar.demo` | `packages/engine/src/workflows/demo.ts` | Yes. Start it with `edgar run demo`.                                                                                                                                                                                                               |
| `card.to-pr` | `packages/agents/src/flows/workflow.ts` | Only by a worker that has the session variables, since every step after the first needs an agent session. A worker without them does not poll feeders that name `card.to-pr`, and says so at start: a `feeders not polled` warning names each one. |

## Step kinds

| Kind       | What it does                                                                                                                                                                               | Example                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| **local**  | Runs inside the database transaction that stores its result. No outside calls. It can jump to another step.                                                                                | Reading an agent's answer and deciding what comes next. |
| **remote** | Makes one call to an outside system. It must say how a crash is resolved: the target dedupes on a call key (`idempotent`), or the step can look up whether the effect happened (`lookup`). | Pushing a branch, opening a pull request.               |
| **agent**  | Opens a session with a coding agent through a runtime extension.                                                                                                                           | Planning, implementing, reviewing.                      |
| **wait**   | Waits for a person, a signal or a time. Only a person wait may have no limit.                                                                                                              | Waiting for an answer, or for a merge.                  |

## The card.to-pr workflow

`card.to-pr` takes a card to a ready pull request that a person merges. Its stages are numbered from 0.

| Stage | Steps                                                                                             | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `seen`, `triage`, `triaged`, `ask`, `asked`                                                       | Marks the card as seen, reads the project, and asks the `triage` agent whether to work on it. "work", or a reply that cannot be read twice, goes on, since an assigned card means go; "nothing" (no code change is asked for) or "person" (only a person can resolve it) ends the run cancelled, with the reason on the card and on the run; "person" also posts the reason where questions go, such as the Slack `questions` channel. A planner that declines ends the run the same way. `ask` and `asked` only serve runs that were already waiting on a triage question before triage stopped asking. |
| 1     | `plan`, `planned`                                                                                 | The `planner` agent writes a plan. EDGAR freezes the input and the settings, so a later stage refuses if they drift. A read-only run posts the plan as an answer and stops here.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2     | `slot`                                                                                            | Makes a fresh checkout of the repository at the base commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 3     | `implement`, `implemented`, `base`                                                                | The `implementer` agent changes the code. For a card labelled `bug`, its new test must fail on the base commit; one that passes there is refused back to the implementer.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 4     | `verify`, `checked`, `blocked`, `unblocked`                                                       | Runs the project's `[[checks]]`. A failure goes back to the implementer. A loop that repeats itself, or reaches `max_attempts` refusals, waits for a person.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 5     | `review`, `reviewed`, `bounce`, `bounced`, `round`, `decided`, `fix`, `fixed`, `park`, `answered` | The `reviewer` agent lists findings. The `bouncer` agent keeps only the findings it can reproduce. The `fixer` agent fixes them, and the run goes back to verify. A stuck loop, or one that has done `review_passes` rounds, parks on a person.                                                                                                                                                                                                                                                                                                                                                          |
| 6     | `branch`, `commit`, `pace`, `pace-wait`, `pace-again`, `draft`                                    | Pushes a branch, makes a commit and opens a draft pull request. Each is looked up after a lost answer, so it happens once. Over `prs_per_hour` or `prs_per_day`, the run waits five minutes and counts again before the draft.                                                                                                                                                                                                                                                                                                                                                                           |
| 7     | `ci-1`, `ci-2`, `ci-3`, `ci-next`, `ready`                                                        | CI cycles, running a failing check again up to `max_repairs` times and waiting at most `ci_wait_minutes`, then marks the pull request ready for review.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8     | `watch`, `merge`, `merged`, `deploy`, `deployed`                                                  | Waits up to 14 days for a person to merge or close the pull request, even past the run's deadline, so team members' comments on it start revisions all that time. With [`[releases]`](../reference/configuration.md#releases), it then waits until the merged fix runs where the project deploys, or until `wait_days` pass, and tells the card either way.                                                                                                                                                                                                                                              |

Both loops are limited by `[limits]` in `edgar.toml`: `max_attempts` for verify and `review_passes` for review. A loop that reaches its limit, or stops making progress, waits for a person.

## Being built

Four more agent roles are being built. Each will have its own step, and a workspace defines the agent in `agents/<name>/AGENT.md`. This section will say how each one starts when its step is in the engine.

| Agent          | What it will do                                                                                                                                               | Tools     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `reviser`      | Changes EDGAR's pull request as a team member asks in its comments or on the card, while the run waits for a merge. Someone outside the team never starts it. | Edits     |
| `answerer`     | Answers a question asked of EDGAR on a card or in chat, in the same thread, and names its sources.                                                            | Read-only |
| `verifier`     | After the checks pass, lists what the change did not prove. The list goes in a "Not verified" section of the pull request.                                    | Read-only |
| `investigator` | Reads a time window of logs and turns each fault into one card, or adds it to an incident that is already open. Log text is untrusted.                        | Read-only |

Only remote steps on the host call the forge. An agent never holds the push credentials.

## How a step survives a crash

- A worker holds a run under a **lease**. It renews the lease while it works. Every write carries the lease's epoch, so a worker that lost its lease writes nothing.
- When a worker dies, the **reaper** finds the expired lease and puts the run back in the queue. A run that crashes too often is parked instead.
- A **remote step** that may have reached the server is resolved before it runs again: an idempotent target dedupes the repeat, and a lookup step asks whether the effect already happened.
- A step's own temporary failures are retried three times, backing off from 1 second up to 30 seconds. Crashes do not spend those attempts.

## Writes to the outside world

Two queues send writes after the transaction that caused them commits:

- The **outbox** sends messages, such as notices to Slack, once and in order per lane.
- **Owed writes** set a slot of an outside object (a comment, the status, the labels, the "seen" reaction, the assignee) to its latest value. Writes to one target land in order. A write that may have landed is looked up before it is sent again.

Each comment EDGAR writes carries a hidden marker with an operation id, so a lost answer can be read back instead of posting twice.

## Money and time

Each run has a spend cap, its spend so far and a deadline. The wait for a merge moves the deadline to its own end, since the run spends nothing while it waits. The model proxy meters each request and adds its cost to the run, priced by the dated price in force. A model with no price is refused by the proxy. See [Sessions and sandbox](sessions-and-sandbox.md).
