# Linear

The `linear` extension connects EDGAR to Linear with an API key, and fills two slots: a feeder and a tracker.

## What it does

- **Feeder.** It reads Linear issues as work items, newest changes first, one page per poll, and resumes from where it stopped.
- **Tracker.** It writes comments, the status, labels, the "seen" reaction and the assignee back to an issue. It also files new cards, and lists the open cards of a label.

### Issues as work items

- The feeder reads each issue's priority. An Urgent issue is worked first, then High, then Medium and No priority, then Low. See [which run is claimed first](../concepts/work-items-and-runs.md#which-run-is-claimed-first).
- An issue assigned to the user that owns `LINEAR_API_KEY` starts a team run, whoever wrote it. The feeder reads that user with each page, in the same request.
- A run's question is posted as a comment on its issue, with its answers in words. A team member answers by replying on the issue with one of the answers as the first line, and any instruction on the lines after it. The web app works too. The first answer wins. A reply with only an instruction means one more round where the question offers one, and leaves any other question open.
- The feeder tells talk between people apart, so it starts no run. It reads the first comment of the thread a comment replies in, and the people a comment mentions, as `@handle` or a link to their profile, leaving out code, code blocks and quoted lines. A reply in a thread a person started is talk, unless that first comment or the reply names EDGAR's user or one of the feeder's `mentions`. A thread an integration started counts as a person's. A comment whose words open with a mention of someone other than EDGAR's user, and never name EDGAR, is talk too, such as `@jf where is this coming from?`; `Use a 5min timeout instead, cc @bill` is not. See [`[[feeders]]`](../reference/configuration.md#feeders).
- The feeder names whose request an issue is, for the message that its pull request is ready. It is the first person who assigned it to EDGAR's user, so handing a card back to EDGAR to start it again keeps who asked. When EDGAR took it on a team member's request in a comment, it is that member. Else it is the author. On an issue EDGAR filed from a chat, it is the person named in the issue's last line, `Asked in chat by <address>.`. The feeder reads the newest 50 entries of the issue's history, and the 50 comments it reads for context.

### Filing cards

The tracker can file a new card, and list the open cards that wear a label.

- A person who asks EDGAR in chat to file a card gets one filed here, assigned to EDGAR's own user. See [Slack](slack.md#what-it-does).
- An [`[[investigate]]`](../reference/configuration.md#investigate) entry files what it finds here, unassigned unless its source names a person, and a feed with `assigned = "me"` never reads such a card. It lists the open cards that wear its incident label, so the next window knows which incidents are still open.
- The keys of every team of the Linear workspace, not only the teams in `teams`, are dropped from text EDGAR posts to a public repository. EDGAR reads every team's key from Linear when a public write first needs them, joins them with `teams`, and reads them again once they are an hour old, so a new team is known within the hour. A failed read keeps the last good list. Before any read has succeeded, a failed read makes that one write drop any text of a key's shape, such as `AES-256`, and the next write reads again. Nothing is read when the mount is built.
- A card goes to the team its request names, such as the `team` option of [`edgar-self`](edgar-self.md#only-open-tickets), else to the mount's first team in `teams`. With neither, it cannot file, and answers `error_linear_team_unknown`.
- A card whose request names a person by email is assigned to the Linear user with that email. A workspace with no such user answers `error_linear_assignee_unknown`, and nothing is filed.
- A card is created under an id made from its key, so a retry finds it and never files a second one.
- EDGAR records each card it files, so no Linear mount, whatever its key, starts a run from it. To have EDGAR work an incident card it filed, assign the card to EDGAR's user. With `assigned: 'me'`, a comment asking EDGAR to take it works too; on a feed without it, assign the card. Deleting a card's hidden marker does not hand it over.
- A card EDGAR files for a feed's item carries the item's whole text, under a line naming the feed's mount and the item's link, as [Configuration](../reference/configuration.md#feeders) says.
- A team member's reply on a card EDGAR filed for a run reaches that run, as [Configuration](../reference/configuration.md#feeders) says, only when the project has a feeder of this mount that reads the card: the card is in the mount's first team and assigned to EDGAR's user, so the mount needs that team in `teams` and either `assigned: 'me'` or no `label`. A mount that reads only a label the filed card does not wear never sees the reply.
- A reply picks a filed card back up only while the card is still EDGAR's when the feeder reads the reply, as the rule below says: assigned to EDGAR's user, or held by the person, or nobody, that a run of the card handed it to. The feeder reads who has the card with each comment. A reply on a filed card a person took starts nothing, and is not acted on later; to have EDGAR work it again, assign the card back to EDGAR's user and reply again.
- The card EDGAR filed is the item's text from then on. A feeder that reads the card, as for a reply above, keeps its newest title and description, and the first ones it read after filing. EDGAR changes a filed card's description only when an Admin refreshes its text, below, so a title or description that differs from that first read is a person's edit. The card is not shown as an item of the feeder, and its text alone never starts a run.
- Every new run of a filed card takes the card's title and description in place of the item's when a person edited them: a run a reply or an edit picks back up, and a retry from the web app, the CLI or the MCP. The item's other fields, such as its findings, labels and links, stay as they were. The card's text stays outside text, fenced in every prompt as the item's is.
- An edit to the card's title or description picks the card back up the way a team member's reply does: when the card's newest run ended without a merged change and no run of the card or its item still moves, EDGAR retries the run from its start with the card's text, once for each edited version. While a run moves, nothing starts, and the next run of the card takes the edit. A card whose run succeeded, or a card that is not EDGAR's when the edit is read (assigned to EDGAR, or still held by the person, or nobody, that a run of the card handed it to), is never started again by an edit; its text still serves the card's next run. The first read after filing comes with the next poll; an edit made before it counts as the card's first text.
- A filed card carries a line naming where its item came from, with the item's link, then the item's whole text, cut at 60,000 characters. Cards filed by older versions carry only that first line. An Admin gives them the full text with `edgar cards retext` (see the [CLI reference](../reference/cli.md#edgar-cards-retext)): it reads each open filed card from Linear, writes the new description, reads the card back, and keeps the description that read answers as the card's text and its first read, so the next poll counts no edit and starts nothing. It leaves alone a closed card, a card no run of EDGAR's holds, a card that already says the new words, whatever markdown Linear added, and a card a person edited, and never changes a title. An image Linear hosts again under its own address counts as a change: a card holding one is left as edited when no poll read it since filing, and written once more with the same words otherwise. It starts no run, posts no comment and sends no message. Add `--dry-run true` to see what would change first.
- A card wears the labels it asked for. The team's own label is used before the workspace's, and a label the team lacks is created on the team.

### Taking cards the way a single queue does

One Linear user for EDGAR, one queue, many projects: a person assigns a card to EDGAR's user, or asks it in a comment, and the card goes to the one project it is about.

- With `assigned: 'me'`, only cards assigned to EDGAR's user become work items, in every team unless `teams` is set. The feeder checks each card's assignee itself, so a card assigned to someone else never becomes one, unless an EDGAR run still works on it.
- A card assigned to EDGAR's user starts one run. Completed, canceled and duplicate cards start none.
- A team member can ask EDGAR to take a card not yet assigned to it. The comment mentions EDGAR's user, as `@handle` or a link to its profile, and asks for work with a word such as fix, take, implement, review or change. For example: `@edgar-bot please fix this`, where `edgar-bot` is the handle of EDGAR's Linear user.
- EDGAR then assigns the card to itself. The assignment is an owed write: it is kept in the database with the comment, sent once, and read back after a lost answer. The next poll takes the card.
- Only a team member's request counts. An outside author's does not, because a card assigned to EDGAR runs as the team's. A question that mentions the user without a work word is left out.
- Each poll also reads, by id and in the same request, the cards of the mount whose runs have not ended, and the cards runs filed here, with their comments, up to 200 cards, those of the newest runs first. When that set of cards changes in the middle of a sweep, the sweep starts again from its lower bound rather than go on with a cursor read under the old set. So a card EDGAR handed to a person, or a filed card without the feed's `label`, is still heard while its run lives: an approval answered there reaches the run, and closing the card cancels it. A card with no live run is filtered as before. A card a pull request under review names by its short key, such as `ENG-412`, is looked up by its team's key and number, at most once an hour, and its runs keep its id, so it is read by id like the others. Such a card stays its owner's: a review never reassigns it or moves it back, and a comment on it does not reach the review.
- The feeder tells when someone last handed each open card to EDGAR's user, from the card's newest 50 history entries: the newest entry that assigned it to that user, made by someone else. A hand-over EDGAR's user made itself, such as a run taking its card back, does not count, and neither does an assignment no person or account made. So with `assigned: 'me'`, a card handed to a person and back to EDGAR after its run ended starts its next run, though the feed never read it while the person held it. See [Work items and runs](../concepts/work-items-and-runs.md#a-card-can-run-again).
- EDGAR works only on a card that is still its own. A card is EDGAR's while it is assigned to EDGAR's user, or while the person, or nobody, that a run of the card's retry chain handed it to still holds it. A retry counts the hand-overs of the run it retries, and that run's other retries. A hand-over a run of another retry chain made does not count.
- Each poll also reads who has the card of each run that has not ended, whether it waits in the queue, runs or waits, 50 cards a request, for the oldest 200 such runs. A card that is not EDGAR's ends its run. A card a person assigned to themselves is taken: its thread hears it and EDGAR cancels the run. A card nobody holds ends its run with the reason "The card is no longer assigned to EDGAR." A card the feeder does not find ends nothing, since a lost access or a partial answer would otherwise end every run. A running run stops at its next check. When the read fails, the `feed polled` log line names its code in `takenCheck`, and no run ends.
- Before each write to a run's own card, such as a comment, a move, a label or the seen reaction, EDGAR reads who has the card. When it is not EDGAR's, the write is not sent, the run's timeline says it was skipped because the card is not assigned to EDGAR now, and the run ends as above. When the read fails, the write waits and is tried again later. A card a run files, and a write to any other card, is not checked.
- A retry of a run of such a card reads who has the card first. When it is not EDGAR's, the retry is refused with `error_run_card_not_edgars`: assign the card to EDGAR, then retry.
- The card goes to one project: a label `web` or `svc:web` sends it to web; else the one project name or alias in its text; else the default project. A card whose labels name two projects goes to the default project, and the log says `items not routed by name`. Without a default project, a card nothing routes starts no run and is logged the same way.
- A card stays with the project that first ran it.

The routing rules are in [Configuration](../reference/configuration.md#routing). They work for any feeder whose items carry labels and text.

## Before you start

- A Linear account that can see and edit the teams EDGAR works in. A user of its own for EDGAR works best, so its comments and assignments are clearly EDGAR's.
- A personal API key of that user. See Linear's [API and Webhooks](https://linear.app/docs/api-and-webhooks) page.
- The team keys, such as `ENG`, for `teams`.
- The workflow states and labels EDGAR will write must already exist in Linear, except labels on a filed card.

## Set it up

1. Make a personal API key in Linear's settings.
2. Put it in the workspace `.env`:

   ```text
   LINEAR_API_KEY=<your key>
   ```

3. Mount it in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { linear } from '@edgar/extension-linear';

   export default defineConfig({
     extensions: [linear({ teams: ['ENG'], label: 'edgar' })],
   });
   ```

4. Point a feeder at the mount in `projects/api/edgar.toml`:

   ```toml
   [[feeders]]
   mount = "linear"
   workflow = "card.to-pr"
   ```

5. Run `edgar doctor <workspace>`.

For a single queue, mount it with `linear({ assigned: 'me' })`. Let every project read that mount, and add `[routing]`:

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

A second mount for another Linear workspace reads its key under another name:

```ts
linear({ teams: ['OPS'] }, { id: 'ops', environment: { LINEAR_API_KEY: 'OPS_LINEAR_API_KEY' } });
```

## Options

| Option                  | Type            | Default   | Allowed values     | What it does                                              |
| ----------------------- | --------------- | --------- | ------------------ | --------------------------------------------------------- |
| `teams`                 | list of strings | all teams | 1 to 20 team keys  | The teams the feeder reads. A card is filed in the first. |
| `label`                 | string          | none      | 1 to 80 characters | Only issues with this label become work items.            |
| `assigned`              | string          | none      | `me`               | Only issues assigned to EDGAR's user become work items.   |
| `excludeAssigneeEmails` | list of emails  | none      | up to 50           | Issues assigned to one of them are skipped.               |

A team key is capital letters and digits, up to 10 characters, such as `ENG`.

## Environment variables

| Variable         | Required | What it is                                        |
| ---------------- | -------- | ------------------------------------------------- |
| `LINEAR_API_KEY` | yes      | A Linear API key, at most 200 characters. Secret. |

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host             | Why                           |
| ---------------- | ----------------------------- |
| `api.linear.app` | Every GraphQL call to Linear. |

Calls go over https only, and the extension never follows a redirect.

## What it writes back

- **Comments.** EDGAR creates each comment under an id derived from the write, so a lost answer is read back by that id, not posted twice. The comment's text is only what EDGAR says, with no hidden marker. EDGAR records that id before it sends the comment, so a second Linear mount, read with another key, skips it as EDGAR's own and never takes it for a person's reply, even when the answer to the send was lost.
- **The "seen" reaction** on an issue it picked up.
- **The assignee.** EDGAR assigns a card to its own user when a team member asks it to take it. When a move hands the card over, as below, it assigns the card to the member who asked for the run: the active Linear user with the email that member signs in to EDGAR with, the same address that made them the run's requester. A member with no Linear user, or an address two users share, leaves the assignee as it is, and the run's own journal says why in a `delivery_skipped` line. A stopped run of a person's card with no such member leaves the card with nobody; a machine finding with no such member keeps its assignee.
- **Status.** A feeder that sets `statuses` lets team runs move their issues through the team's columns: `working` when triage decides to work, `review` when the pull request is ready, `waiting` while a person is asked, `testing` after the merge, and `done` once the merged fix runs where the project deploys. With no [`[releases]`](../reference/configuration.md#releases), the merge moves the card to `testing` and then to `done`. A feeder that leaves `done` out never moves a card to Done, so a person does it, and its cards end in `testing`. A run's end moves its card too: `done` when nothing is left to do, `waiting` when a person must act or the run stopped. The moves to `waiting` hand the card to the member who asked for the run. When the run goes on after their answer, or a new run of the same card starts, such as a retry, a revision or a restart from a reply, the card moves back and returns to EDGAR, but only while the member a run handed it to still has it; a card a person reassigned since stays theirs. The state and the assignee change in one write, so a card a person closed, or one in a later column such as `testing`, keeps both, and a feeder that names no `waiting` state changes neither. See [Workflows](../concepts/workflows.md#how-a-run-moves-its-card) and [`[[feeders]]`](../reference/configuration.md#feeders).
- **A change across repositories.** When the plan spans several repositories, only the run that planned it writes to the card. Every pull request of the change turns ready together, and the card gets one comment then, listing each with its link and what it changes, and naming each repository the card did not ask for, with the reason; then one move to In Review. A part that failed gives one comment with its fix and how to retry it, and the card waits on the person who asked. The card moves to `testing` and `done` only once every pull request merged, with one comment listing them all. A part only comments to ask a person a question, naming its repository. See [One change across repositories](../concepts/workflows.md#one-change-across-repositories).
- A status write reads the issue's state first, then moves it to the team's state with that name. It never moves an issue a person completed or canceled, one already in the target state, or one in a later column of its feeder's `statuses`.
- **Labels.** A label write sets labels by name.
- **New cards**, as [Filing cards](#filing-cards) says.
- **A filed card's description**, only when an Admin refreshes filed cards' text, as [Filing cards](#filing-cards) says.

On a mount it also feeds from, `edgard` writes only comments, its "seen" reaction, the assignee, new cards, and the status when the feeder sets `statuses`. It never writes the issue's other labels there. Set `tracker = "linear"` to have the run's other comments posted on the issue too. When that feeder sets no `statuses`, `edgard` logs `team trackers take comments only`.

## Limits

- Each call waits at most 15 seconds, and reads at most 4 MiB of answer.
- The feeder reads one page of 50 issues per poll.
- A status or label write needs the state or label to exist in Linear already.
- A request for work is found by a word list, not by reading intent. A request in other words is not taken.
- With `assigned: 'me'`, the feeder reads the comments on every issue of its teams and label, to find requests on issues not yet assigned. That costs more requests on a busy workspace. Set `poll_seconds` higher on the feeder if the key nears its limit.
- A listing of open cards reads at most 50 cards a page.

## Errors

| Code                            | When                                                    | Fix                                                        |
| ------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| `error_linear_unauthenticated`  | Linear refused the API key.                             | Set a valid personal API key.                              |
| `error_linear_denied`           | The key may not run the call.                           | Use a key whose user can see and edit the teams.           |
| `error_linear_rate_limited`     | Linear limits the key until a time it names.            | Wait. EDGAR retries after it.                              |
| `error_linear_invalid`          | Linear refused the call as invalid.                     | Check the team keys, label and card exist in Linear.       |
| `error_linear_unavailable`      | Linear did not answer.                                  | Wait. The poll tries again.                                |
| `error_linear_redirected`       | Linear answered with a redirect.                        | Check that no proxy redirects calls to Linear.             |
| `error_linear_fetch_refused`    | EDGAR refused a URL that is not a declared host.        | Report it. This is a bug in the extension.                 |
| `error_linear_bad_answer`       | Linear's answer could not be read.                      | Report it with the logged cause.                           |
| `error_linear_unexpected`       | Linear answered with something EDGAR does not classify. | Report it with the logged cause.                           |
| `error_linear_team_unknown`     | No team to file a card in.                              | Set `teams` to a team key the API key can see.             |
| `error_linear_assignee_unknown` | No user with the assignee's email.                      | Use the email of a Linear user, or leave the assignee out. |
| `error_linear_state_unknown`    | The team has no state with that name.                   | Add the state in Linear, or change the name in `statuses`. |
| `error_linear_label_unknown`    | Linear has no label with that name.                     | Create the label in Linear, or fix its name.               |
| `error_linear_desired_invalid`  | A write holds a value Linear cannot take.               | Report it. The step sent a bad value.                      |

Every code is in [Error codes](../reference/errors.md#linear-extension).

## Troubleshooting

| You see                                            | What to do                                                                               |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `LINEAR_API_KEY is not set (needed by linear)`     | Set `LINEAR_API_KEY` in the workspace `.env`.                                            |
| No work items arrive                               | Check `teams`, `label` and `assigned`, and the feeder's `workflow`.                      |
| A comment asking EDGAR to take a card does nothing | Check the comment mentions EDGAR's user, uses a work word, and comes from a team member. |
| A card goes to the wrong project                   | Check its labels and text against the project names and aliases in `[routing]`.          |
| The card's status does not move                    | Check the feeder sets `statuses`, and that the team has a state with each name.          |
| Filing from chat fails                             | Set `teams`; a card is filed in the first team.                                          |

A worker polls only feeders whose workflow it loads, and it loads `card.to-pr` only with the session variables set.
