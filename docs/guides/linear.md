# Linear

The `linear` extension connects EDGAR to Linear with an API key. It gives two capabilities:

- a **feeder** that reads Linear issues, newest changes first, as work items;
- a **tracker** that writes comments, the status, labels, the "seen" reaction and EDGAR as the assignee back to an issue. For an `[[investigate]]` entry it also lists the open issues of a label and files new issues with their labels, unassigned, in the mount's first team in `teams`. An issue is created under an id made from its key, so a retry finds it and never files a second. A label the team lacks is created.

## The smallest example

```ts
import { defineConfig } from '@edgar/core';
import { linear } from '@edgar/extension-linear';

export default defineConfig({
  extensions: [linear({ teams: ['ENG'], label: 'edgar' })],
});
```

```text
LINEAR_API_KEY=<your key>
```

```toml
[[feeders]]
mount = "linear"
workflow = "card.to-pr"
```

## Options

| Option                  | Default   | Meaning                                                                                                              |
| ----------------------- | --------- | -------------------------------------------------------------------------------------------------------------------- |
| `teams`                 | all teams | 1 to 20 Linear team keys, such as `ENG`.                                                                             |
| `label`                 | none      | Only issues with this label become work items. 1 to 80 characters.                                                   |
| `assigned`              | none      | `"me"`: only issues assigned to the user of `LINEAR_API_KEY` become work items, in every team unless `teams` is set. |
| `excludeAssigneeEmails` | none      | Up to 50 emails. Issues assigned to one of them are skipped.                                                         |

## Environment

| Variable         | Required | Meaning                                   |
| ---------------- | -------- | ----------------------------------------- |
| `LINEAR_API_KEY` | yes      | A Linear API key, at most 200 characters. |

The extension may reach only `api.linear.app`.

## What it does

- A run's question is posted as a comment on its issue, with its answers in words. A team member answers it by replying on the issue with one of the answers as the first line and any instruction on the lines after it, or in the web app; the first answer wins. A reply with only an instruction means one more round where the question offers one, and leaves any other question open.
- On a mount it also feeds from, `edgard` writes only comments, its "seen" reaction and itself as the assignee of a card a team member asked it to take. Set `tracker = "linear"` to have the run's other comments posted on the issue too; `edgard` then logs `team trackers take comments only` and never moves the issue or changes its labels. Status and labels are written when a feeder names the tracker from another mount.
- A feeder that sets `statuses` lets team runs move their issues through the team's columns: `working` when triage decides to work, `review` when the pull request is ready, `waiting` while a person is asked, `testing` after the merge, and `done` once the merged fix runs where the project deploys, which needs [`[releases]`](../reference/configuration.md#releases). See [`[[feeders]]`](../reference/configuration.md#feeders).
- The feeder reads one page per poll and resumes from where it stopped.
- The feeder reads each issue's priority: an Urgent issue is worked first, then High, then Medium and No priority, then Low. See [which run is claimed first](../concepts/work-items-and-runs.md#which-run-is-claimed-first).
- With `assigned: 'me'`, each poll also reads who has each card whose run waits on a person, 50 cards a request, for the oldest 200 such runs. A card a person assigned to themselves is taken: its thread hears it ([Slack](slack.md#what-it-does)) and EDGAR cancels the run. A card assigned to EDGAR's user or to nobody keeps its run waiting. When the read fails, the `feed polled` log line names its code in `takenCheck`, and the run keeps waiting.
- An issue assigned to the user that owns `LINEAR_API_KEY` starts a team run, whoever wrote it. The feeder reads that user with each page, in the same request.
- The feeder names whose request an issue is, for the message that its pull request is ready: whoever last assigned it to EDGAR's user, or, when EDGAR took it on a team member's request in a comment, that member; else its author. On an issue EDGAR filed from a chat, it is the person named in the issue's last line, `Asked in chat by <address>.`. It reads the newest 50 entries of the issue's history and the 50 comments it reads for context.
- A status write reads the issue's state first, then moves it to the team's state with that name. It never moves an issue a person completed or canceled, and never moves an issue back from a later column of its feeder's `statuses`. A label write sets labels by name.
- Every comment EDGAR writes carries a hidden marker, so a lost answer is read back, not posted twice.

## Taking cards the way a single queue does

One Linear user for EDGAR, one queue, many projects: a person assigns a card to EDGAR's user, or asks it in a comment, and the card goes to the one project it is about.

Mount Linear so that it reads only the cards assigned to EDGAR's user:

```ts
linear({ assigned: 'me' });
```

Let every project read that mount, and add `[routing]` to the root `edgar.toml`:

```toml
# edgar.toml
[routing]
default_project = "api"
```

```toml
# projects/api/edgar.toml
[[feeders]]
mount = "linear"
workflow = "card.to-pr"

[routing]
aliases = ["backend"]
```

```toml
# projects/web/edgar.toml
[[feeders]]
mount = "linear"
workflow = "card.to-pr"
```

What happens:

- A card assigned to EDGAR's user starts one run. Completed, canceled and duplicate cards start none.
- A team member who writes `@edgar-bot please fix this` on a card not assigned to EDGAR, where `edgar-bot` is the handle of EDGAR's Linear user, makes EDGAR assign the card to itself. The next poll takes it.
- The card goes to one project: a label `web` or `svc:web` sends it to web; else the one project name or alias in its text; else the default project, api. A card whose labels name both projects goes to api, and the log says `items not routed by name`. Without a default project, a card nothing routes starts no run and is logged the same way.
- A card stays with the project that first ran it.

The rules are in [Configuration](../reference/configuration.md#routing). They work for any feeder whose items carry labels and text.

## When something fails

| You see                                        | What to do                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `LINEAR_API_KEY is not set (needed by linear)` | Set `LINEAR_API_KEY` in the workspace `.env`.                                                   |
| `error_linear_unauthenticated`                 | The key is wrong or was revoked. Make a new one.                                                |
| `error_linear_team_unknown`                    | The mount has no `teams`, or the API key sees no team with that key. Fix `teams`.               |
| `error_linear_state_unknown`                   | The team has no state with that name. Add the state in Linear, or change the name EDGAR writes. |
| `error_linear_label_unknown`                   | Linear has no label with that name. Create it in Linear.                                        |
| `error_linear_rate_limited`                    | Linear limits the key until the time it names. EDGAR retries after it.                          |

Every code is in [Error codes](../reference/errors.md#linear-extension).

## Next

- [GitHub](github.md), for the forge that opens pull requests.
- [Slack](slack.md), to ask people questions.
