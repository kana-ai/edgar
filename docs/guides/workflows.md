# Workflows

The `workflows` extension holds the workflows that take a card to a pull request with agent sessions. It is built into `edgard`, so you do not mount it.

## What it does

A worker that runs agent sessions registers six workflows from this package. Each line links to where [Workflows](../concepts/workflows.md) explains its stages and steps.

- [`card.to-pr`](../concepts/workflows.md#the-cardto-pr-workflow) takes a card to a ready pull request that a person merges.
- [`card.revise`](../concepts/workflows.md#the-workflows-that-exist) changes EDGAR's open pull request as a team member's comment asks, pushes, and replies.
- [`card.answer`](../concepts/workflows.md#the-workflows-that-exist) answers a question asked of EDGAR on a card, a pull request or in chat, and names its sources.
- [`pr.review`](../concepts/workflows.md#the-prreview-workflow) reviews a pull request a person opened, fixes what it finds and pushes the fix, and asks its author before it fixes a protected path.
- [`document.write`](../concepts/workflows.md#the-workflows-that-exist) writes one text in a project, for an extension route that calls `write`, as [Screens and routes](../concepts/extensions.md#screens-and-routes) says.
- [`window.investigate`](../concepts/workflows.md#the-workflows-that-exist) reads a window of logs and open incidents, and files what it finds as cards.

### Agents each workflow runs

Each agent is an `agents/<name>/AGENT.md` in the workspace. `edgar init` writes all of them except `writer`, which `document.write` needs. A project's [`[stages]`](../reference/configuration.md#stages) can give a step another agent.

| Workflow             | Agents                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `card.to-pr`         | `triage`, `analyst`, `planner`, `implementer`, `reviewer`, `bouncer`, `fixer`, `verifier`, `merger` |
| `card.revise`        | `reviser`                                                                                           |
| `card.answer`        | `answerer`                                                                                          |
| `pr.review`          | `reviewer`, `bouncer`, `fixer`                                                                      |
| `document.write`     | `writer`, or a variant the route names, such as `writer-opus`                                       |
| `window.investigate` | `investigator`                                                                                      |

`window.file` runs no agent.

The `analyst` runs only when the project sets `analyze = true` under [`[project]`](../reference/configuration.md#project). The `merger` runs only when a ready pull request no longer merges into its base.

### How a run starts

- A feeder picks `card.to-pr` or `pr.review` with its `workflow` key in the project file. Each item it reads starts one run of that workflow. See [`[[feeders]]`](../reference/configuration.md#feeders).
- A team member's comment on the pull request or card of a run that waits for its merge starts `card.revise`. An outside author never starts it, and neither does talk between people: a reply in a thread a person started without asking EDGAR, or a comment that opens by mentioning another person, when it does not name one of the feeder's `mentions`. See [`[[feeders]]`](../reference/configuration.md#feeders).
- A team member's comment on the card EDGAR filed for a run whose item is no card on its tracker acts as a comment on the run. When that run ended without a merged change and no run of the card or its item still moves, any such reply starts the card again: a retry of the run from its start, with the reply as the team's instruction. A person's edit to the card's title or description starts it again the same way, and the new run takes the card's text. See [`[[feeders]]`](../reference/configuration.md#feeders).
- Any other comment that names one of the feeder's `mentions`, such as `@edgar`, starts `card.answer`. So does a question in chat.
- Each window of an [`[[investigate]]`](../reference/configuration.md#investigate) entry starts one `window.investigate` run, or one `window.file` run when the entry sets `agent = false`.
- An extension route starts `document.write`.

## Before you start

- A worker with agent sessions. Set the six session variables of `edgard`, as [Environment](../reference/environment.md#edgard) says. A worker without them loads none of these workflows. It says so at start: a `feeders not polled` warning names each feeder it skips, and an `investigate entries not run` warning names each `[[investigate]]` entry.
- A mounted coding-agent runtime, such as [Claude Code](claude-code.md), [Claude Agent SDK](claude-sdk.md) or [Codex](codex.md).
- An `agents/<name>/AGENT.md` in the workspace for each agent these workflows run. `edgar init` writes all of them except `writer`, which `document.write` needs. See [Agents and skills](../reference/configuration.md#agentsnameagentmd).
- A mounted forge, such as [GitHub](github.md), for `card.to-pr`, `card.revise` and `pr.review`.
- For `window.investigate` and `window.file`, a mount with a `logs` slot and a tracker that can file cards and list them by label, such as [Linear](linear.md).

## Set it up

1. Mount a runtime, a forge and a feeder in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { claudeCode } from '@edgar/extension-claude-code';
   import { github } from '@edgar/extension-github';

   export default defineConfig({
     extensions: [github({ repos: ['acme/api'] }), claudeCode()],
   });
   ```

2. Name the workflow in a feeder of the project file, `projects/<name>/edgar.toml`:

   ```toml
   [[feeders]]
   mount = "github"
   workflow = "card.to-pr"
   tracker = "github"
   ```

3. To investigate logs, add an `[[investigate]]` entry to the same file:

   ```toml
   [[investigate]]
   source = "logs"
   tracker = "linear"
   every_minutes = 15
   ```

4. Run `edgar doctor <workspace>`, then start `edgard work`.

`card.revise` and `card.answer` need no feeder of their own, as [How a run starts](#how-a-run-starts) says.

## Options

None. The extension is not mounted, so it takes no options. Only `card.to-pr` takes knobs, under [`[workflows."card.to-pr"]`](../reference/configuration.md#workflowscardto-pr) in `edgar.toml` or a project file. Its loops and pace follow [`[limits]`](../reference/configuration.md#limits), and each agent step follows [`[stages]`](../reference/configuration.md#stages). [`[approvals]`](../reference/configuration.md#approvals), [`[releases]`](../reference/configuration.md#releases) and [`[[investigate]]`](../reference/configuration.md#investigate) shape the runs too.

A worker with agent sessions does not start when a `[workflows]` table names an unknown knob, a value out of range, or another workflow: it gives `error_workflow_knob_invalid`. A run reads its knobs and stage settings once, at its first step, and keeps them.

## Environment variables

None of its own. The workflows run only on a worker that has the session variables of `edgard`. See [Environment](../reference/environment.md#edgard).

## Hosts it reaches

None. Each workflow reaches the outside only through the mounts it uses: the forge, the tracker, the notifier, the log source and the runtime.

## What it writes back

- On the card: the "seen" reaction, comments, questions, EDGAR's own `edgar:` labels, and the status moves a feeder's `statuses` asks for.
- On the forge: a branch, commits and a pull request ready for review, whose body names what is open before merge. It never merges.
- On a person's pull request, from `pr.review`: one commit of its fixes, then one review that marks each finding fixed or open, with notes and suggestions on the open ones, and, for a finding it asked about, replies in its threads and one commit of each fix its author approved.
- On the tracker, from `window.investigate` and `window.file`: new cards with the `incident` label, or comments on the open ones.
- To the notifier: notices for people, such as questions and ready pull requests.

## Limits

- The loops of `card.to-pr` stop at the `[limits]` it reads: `max_attempts` for verify, `review_passes` for review and `max_repairs` for CI. When the verify or review loop reaches its limit, or stops making progress, the plan goes back to the planner, at most twice a run, and the run ends declined only after that; the CI loop waits for a person.
- `pr.review` checks out only a team member's pull request. A review by comments only, with no checkout, is not yet built.
- Workflows are TypeScript code. There is no workflow file format.

[Workflows](../concepts/workflows.md) gives each workflow's waits and caps.

## Errors

| Code                               | When                                                                                                                                                                                                    | Fix                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `error_plan_invalid`               | The planner's plan does not match its schema.                                                                                                                                                           | The planner replies with one plan object.                                                      |
| `error_plan_drifted`               | After the plan, the project protected a path the change touches, or added an approval before the verifier read the change. Any other change to the project leaves the run going on what the plan froze. | Start a new run from the card.                                                                 |
| `error_flow_declined`              | EDGAR declined the card.                                                                                                                                                                                | Nothing; a changed card starts a new run.                                                      |
| `error_plan_rejected`              | The plan still turned out wrong after planning again twice.                                                                                                                                             | Say more about the change on the card, then start a new run.                                   |
| `error_flow_decided`               | A person decided to change nothing, or EDGAR closed the finding in its scanner on proof it checked.                                                                                                     | Nothing; start a new run from the card if the decision changes.                                |
| `error_flow_read_only`             | The card's author is outside the team.                                                                                                                                                                  | A team member opens the card again.                                                            |
| `error_change_covered`             | A pull request merged since the base, or one closed without merging lately, makes it.                                                                                                                   | Nothing; read that pull request, or reply naming a closed one.                                 |
| `error_change_unknown`             | A change of a shared file could not be read, so it was noted and not counted as the same.                                                                                                               | Nothing; the run went on.                                                                      |
| `error_open_unread`                | Some open pull requests were not read, past the forge's page limit or the counts a run reads.                                                                                                           | Nothing; the run went on.                                                                      |
| `error_open_stale`                 | An open pull request that may make the same change has not been updated in 14 days.                                                                                                                     | Nothing; the run went on. Close it if it is abandoned.                                         |
| `error_wait_released`              | A run or pull request this run waited for ended, parked, or stopped changing the same files.                                                                                                            | Nothing; the run went on. Retry or cancel that run if it parked.                               |
| `error_window_source_unknown`      | No log source is mounted under the entry's `source`.                                                                                                                                                    | Mount it, or fix `source` in `[[investigate]]`.                                                |
| `error_flow_answer_invalid`        | An agent's reply could not be read twice in a row.                                                                                                                                                      | Retry the run from its page.                                                                   |
| `error_flow_state_invalid`         | A step's stored state does not match its shape.                                                                                                                                                         | Report the run; the workflow changed under it.                                                 |
| `error_base_unproven`              | A bug's new test does not fail on the base commit.                                                                                                                                                      | Write a test that fails before the fix.                                                        |
| `error_base_test_missing`          | A bug card has no test that shows the bug.                                                                                                                                                              | Add such a test and name its command.                                                          |
| `error_verify_failed`              | A check did not pass.                                                                                                                                                                                   | Fix the change so every check passes.                                                          |
| `error_dependency_unresolved`      | The change asks for a dependency version no release in its registry satisfies.                                                                                                                          | Write a version that exists, or leave the pin when no fix is released yet.                     |
| `error_registry_unavailable`       | A package registry did not answer the dependency check.                                                                                                                                                 | Nothing; the step asks again.                                                                  |
| `error_dependency_check_stopped`   | The dependency check ran out of time before every registry answered.                                                                                                                                    | Nothing; the step checks again.                                                                |
| `error_checks_environment`         | The failed checks fail on the base commit too, so the check environment is broken.                                                                                                                      | Fix the environment the checks run in, then retry the run.                                     |
| `error_work_unfinished`            | The implementer left part of the plan undone.                                                                                                                                                           | Finish it, or replan.                                                                          |
| `error_check_command_missing`      | A check's program is missing or cannot run.                                                                                                                                                             | Install the program, or fix the check's command.                                               |
| `error_flow_stopped`               | EDGAR or a person stopped the run.                                                                                                                                                                      | Start a new run when the card should be worked.                                                |
| `error_paths_unrecorded`           | The change holds paths not recorded before the checks ran.                                                                                                                                              | Start a new run.                                                                               |
| `error_scan_refused`               | The credential scan refused the push.                                                                                                                                                                   | Remove the credential from the change.                                                         |
| `error_protected_path`             | The change touches a protected path.                                                                                                                                                                    | A person answers the question, or makes the change by hand.                                    |
| `error_forge_unknown`              | No forge is mounted under the project's mount id.                                                                                                                                                       | Mount one, or fix the project file.                                                            |
| `error_forge_review_unsupported`   | The forge cannot post a review.                                                                                                                                                                         | Mount a forge that posts reviews.                                                              |
| `error_base_missing`               | The project's default branch does not exist.                                                                                                                                                            | Name a branch that exists.                                                                     |
| `error_ci_pending`                 | CI still runs.                                                                                                                                                                                          | Wait; the run looks again.                                                                     |
| `error_pulls_limited`              | The pull request pace ran out the run's time.                                                                                                                                                           | Raise `prs_per_hour` or `prs_per_day`, or retry later.                                         |
| `error_ci_stopped`                 | CI stopped the pull request.                                                                                                                                                                            | Fix the failing checks, then start a new run.                                                  |
| `error_catch_up_stopped`           | EDGAR or a person stopped after the pull request could not catch up.                                                                                                                                    | Resolve the conflicts by hand, or close the pull request.                                      |
| `error_pull_closed`                | The pull request was closed without a merge.                                                                                                                                                            | Reopen the card to try again.                                                                  |
| `error_pull_unreviewable`          | A pull request conflicts with its base, changes no file, or comes from an author outside the team.                                                                                                      | Fix what the reason names; a new push or a new comment that asks for a review then starts one. |
| `error_pull_repository_mismatch`   | The pull request is not in the project's repository.                                                                                                                                                    | Give each repository of the mount its own project.                                             |
| `error_pull_fork`                  | The pull request comes from a fork.                                                                                                                                                                     | Open it from a branch of the repository.                                                       |
| `error_pull_author_mismatch`       | The forge names another author than the work item.                                                                                                                                                      | Nothing; the next version starts a new review.                                                 |
| `error_pull_base_not_default`      | The pull request goes into another branch than the default.                                                                                                                                             | Review it by hand.                                                                             |
| `error_pull_head_protected`        | The pull request comes from a protected branch.                                                                                                                                                         | Open it from a branch of its own.                                                              |
| `error_pull_head_unchecked`        | The forge cannot tell whether the head branch is protected.                                                                                                                                             | Mount a forge that reads branch protection.                                                    |
| `error_pull_default_branch`        | The pull request comes from the default branch.                                                                                                                                                         | Open it from a branch of its own.                                                              |
| `error_evidence_invalid`           | An evidence provider broke its contract.                                                                                                                                                                | Update that extension; it is a bug there.                                                      |
| `error_evidence_threw`             | An evidence provider threw.                                                                                                                                                                             | Update that extension; it is a bug there.                                                      |
| `error_evidence_late`              | An evidence provider did not answer in its time.                                                                                                                                                        | Make the provider faster, or unmount it.                                                       |
| `error_evidence_unshown`           | The checkout held a fix that was not pushed, so the review's evidence was not taken.                                                                                                                    | Nothing to do; the next push takes it.                                                         |
| `error_body_unwritten`             | The description could not be written with the new evidence when CI stopped.                                                                                                                             | Nothing to do; the run ends as it would have.                                                  |
| `error_evidence_unread`            | The change could not be read when its evidence was taken again.                                                                                                                                         | Nothing to do; the next push takes it again.                                                   |
| `error_stage_required`             | A project turns off a stage every run needs.                                                                                                                                                            | Remove `enabled = false` from that stage.                                                      |
| `error_stage_needs`                | A project runs a stage but turns off one it needs.                                                                                                                                                      | Turn both off, or turn the needed one on.                                                      |
| `error_stage_approval_unsupported` | A project asks for approval before a stage that cannot wait.                                                                                                                                            | Remove `approval` from that stage.                                                             |
| `error_stage_agent_unknown`        | A stage names an agent with no `AGENT.md`.                                                                                                                                                              | Add the agent, or fix its name.                                                                |
| `error_workflow_knob_invalid`      | A `[workflows]` table sets an unknown knob or a value out of range.                                                                                                                                     | Remove the knob, or set it in range.                                                           |

Every code is in [Error codes](../reference/errors.md#workflows-extension).

## Troubleshooting

| You see                                                    | What to do                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `feeders not polled` when `edgard work` starts             | The worker has no session variables. Set all six, or none, as [Environment](../reference/environment.md#edgard) says.    |
| `investigate entries not run` when `edgard work` starts    | The same: the worker has no agent sessions.                                                                              |
| `investigate entries not filed` when `edgard work` starts  | The entry's tracker cannot file and list cards. Name a tracker that can, such as `linear`.                               |
| A run waits and its card has the `edgar:needs-human` label | It asked a person. Answer on the card, in chat or on the run's page.                                                     |
| A run ends Declined                                        | Triage or the planner declined the card. The card says why. Edit the card to run it again.                               |
| A run waits on "Asked you to decide before the plan"       | The planner needs a person's decision. Pick an option on the run's page, in chat, or on the card when it takes comments. |
| A comment on EDGAR's pull request starts nothing           | An outside author never starts `card.revise`. Only a team member's comment does, and EDGAR's own comments never act.     |
