# Work items and runs

This page gives you the model in five minutes: the words, the path of a work item, and where a person decides.

## The words

| Word          | What it is                                                                         | Where it lives                                        |
| ------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Workspace** | The folder that holds your settings. One EDGAR serves one workspace.               | `edgar.toml`, `edgar.config.ts`, `.env`               |
| **Project**   | One product in the workspace: its repositories, feeders and checks.                | `projects/<name>/edgar.toml`                          |
| **Work item** | A tracker card, an issue, a scanner finding or an incident.                        | Your tracker or your logs                             |
| **Feeder**    | The part of an extension that reads new work items from one source.                | An extension, named in `[[feeders]]`                  |
| **Run**       | One work item going through one workflow.                                          | The `runs` table in Postgres                          |
| **Workflow**  | The list of steps a run goes through, such as `card.to-pr`.                        | Code, in `extensions/workflows` and `packages/engine` |
| **Step**      | One unit of work in a workflow. It is local, remote, agent or wait.                | Code                                                  |
| **Agent**     | A permanent agent with its instructions, model and runtime.                        | `agents/<name>/AGENT.md`                              |
| **Session**   | One sandboxed run of a coding agent, for one agent step.                           | A systemd unit on the worker                          |
| **Extension** | A package that adds a feeder, a tracker, a forge, a runtime or other capabilities. | Mounted in `edgar.config.ts`                          |

The [glossary](../reference/glossary.md) defines every other term.

## Agents and skills

An agent is a Markdown file, `agents/<name>/AGENT.md`: its runtime, its model and how hard it reasons (`effort`), its tools, its skills and its instructions. A skill is `skills/<name>/SKILL.md`: instructions an agent loads when it names the skill.

- EDGAR ships its own skills, `edgar` and `edgar-*`, from the `skills/` folder of this repository. Every workspace can use them without copying them. Those names are kept for EDGAR: a workspace skill named `edgar` or `edgar-*` is refused with `error_skill_reserved`.
- `[agents] skills` in `edgar.toml` lists skills every agent loads, first in its list and once each.
- An agent holds at most 32 skills, counting those. See [Configuration](../reference/configuration.md#agents-and-skills).
- Before a session starts, EDGAR copies each of the agent's skill folders, `SKILL.md` and every file beside it, into the session's home in the slot. The session's instructions list each skill with the path of its `SKILL.md` and tell the agent to read them all before it starts. A link inside a skill folder that leads outside that folder stops the session with `error_skill_link_outside`, and a skill the agent names that the workspace does not hold stops it with `error_session_skill_missing`.

## A workspace is a folder

```text
edgar-workspace/
├── edgar.toml                    # The workspace name and projects; every other section has a default
├── edgar.config.ts               # The extensions you mount, with their options
├── .env                          # Your secrets; never committed
├── .env.example                  # The same names with no values; safe to commit
├── projects/<name>/edgar.toml    # One project: repositories, feeders, checks
├── agents/<name>/AGENT.md        # A permanent agent
├── skills/<name>/SKILL.md        # A skill any agent can use
└── .edgar/                       # EDGAR's private files; never committed
```

`edgar init` writes this folder. `edgar doctor` reads it and names each problem with its fix. Every key is in [Configuration](../reference/configuration.md).

## The path of a work item

1. A **feeder** polls its source every `poll_seconds` and returns a page of items. Each item has an upstream id, a version, an author, a title, a body, labels, a URL and a state, and may have a priority. The title and body are marked as untrusted text.
2. **Intake** decides what to do with each item: start a team run, start a read-only run, or drop it. See [Trust](#trust).
3. The engine **creates a run** once per project and item. A repeat of the same item finds the run that exists instead of making a second one. See [A card can run again](#a-card-can-run-again). On a feeder with `batch`, a team finding that one change can fix together with others, such as a dependency to move, joins the project's waiting run of its kind instead, or the feeder's waiting run that already fixes every package it names, whatever its kind. A finding about a package another run already fixes, from another feeder or at another severity, still starts its own run, and triage ends it as a duplicate. See `batch` and fix targets in the [configuration reference](../reference/configuration.md#feeders).
4. A **worker** claims the run, takes a lease on it, and runs its steps one by one. Each step's result is stored before the next step starts. See [Which run is claimed first](#which-run-is-claimed-first).
5. When the run needs a person, it **waits**: for an answer to a question, or for a person to merge the pull request.
6. The run ends as `succeeded`, `failed` or `cancelled`. A run that keeps crashing ends as `parked`, for a person to look at. When a run fails, runs out of time or is parked by EDGAR, its card gets one comment that says why, unless a step already said why the run stopped. The chat tool hears it only in the run's own thread, when the run posted one; a run that never posted is not announced in any channel, since the card is where its story is told. A failed run gives the cause of its failure, then what a person can do next in the words of that failure's fix; a parked run says it broke off too many times. Neither names a step, since a step's name is the workflow's own word. A fault in EDGAR itself, an `internal` failure, gives neither its cause nor its fix, which are for the run's page, and says it is a fault in EDGAR. With no fix, it suggests a retry from the run's page only when the failure may pass on its own; otherwise it says a person needs to look first. The run's page is linked by the card's key, such as "Open run ENG-412", never by the run's id. When a person cancels a run, from its page or the command line, its card gets one comment that names them and quotes the reason they gave, unless a step already said why the run stopped; a card closed or taken elsewhere gets no comment. A quiet stop (`--quiet true`, or `quiet` in the API) tells nobody: not the card, not the thread and not the person who started the run. It still moves a card the run left in review back to the state that says EDGAR is working on it, when the feeder names [`statuses`](../reference/configuration.md#feeders). The person who started a run is told how it ended, on the channels they chose: a failed run with the sentence its card gets, and a cancelled run with why, such as the reason a step declined it, who cancelled it and what they said, or that its card was closed upstream. A cancel they made themselves tells them nothing. After a person sends a parked or waiting run back to a stage, the run tells its next ending again: on its card, in its thread and to the person who started it.

When a feeder reads that a card was closed, its unfinished runs end `cancelled`, with the reason "The card was closed upstream." in the run's journal. A run that is running stops at its next step. A run that already opened a pull request is left alone: its own merge may be what closed the card, and it ends when the pull request is merged or closed. While that pull request stays open, EDGAR says once on it that the card was closed upstream, so a person checks whether the change is still needed before merging it; a merge that closed the card says nothing. A card closed before its feeder existed cancels nothing.

## Which run is claimed first

Each item, and so its run, has a priority: `urgent`, `high`, `normal` or `low`. An item whose feeder reads none is `normal`, and so is every run stored before priorities existed. The Linear feeder reads the issue's priority: Urgent, High and Low keep their names, and Medium and No priority are normal. The GitHub feeder reads the labels `priority:urgent`, `priority:high` and `priority:low`, and takes the most urgent one when an issue has several. A retry keeps the priority of the run it retries.

A worker takes at most one run of each project in one pass. In a project, it takes a run that already started and must go on first, then the most urgent run, then the one ready longest. Across projects, the project whose next run is most urgent goes first, and projects whose next runs are equally urgent take turns. Every limit still holds: the pause, the spend caps, `triage_concurrency` and the other caps on runs and pull requests. An urgent run that a limit holds back waits like any other.

A priority is read when the run starts. A card whose priority changes later keeps the run's first priority (not yet built: moving a waiting run when its card's priority changes).

## A card can run again

Once a card's newest run has ended as `succeeded`, `failed` or `cancelled`, a new version of the card starts its next run when, since that run started:

- the card was closed and then reopened;
- its title or text changed;
- or it was handed to someone else and then assigned to EDGAR's account again.

It also starts when the card's feeder tells that someone handed the card to EDGAR's account after that run ended, and the card is still assigned to EDGAR, with no edit, even when the feeder never saw the card leave EDGAR, as with a feeder that reads only EDGAR's cards. Which feeders tell this is in each extension's guide, such as [Linear](../guides/linear.md). So to have EDGAR work a card again after its run was stopped, assign it to EDGAR's account again. A hand-over while the run still went on, such as an answer to its question, and a hand-over EDGAR made itself never count. A stopped run's card does not start again on its own.

A finding a scanner or a log source wrote also runs once more with the same facts when its newest run ended more than 30 days ago, so a declined or failed finding is checked again on its own. This recheck happens once for the same facts: once two runs worked them, only new facts start another. A batched finding follows the same rules, and its next run is a new batch. A log incident's facts are its fingerprint, so a declined incident starts again only through that recheck, never because a sighting's count or numbers changed.

A new version that changes none of these, such as a label, a status move or a comment, starts nothing and is linked to the newest run. So EDGAR's own writes on a card after its run never start another one. A retry, from any stage, counts as working on the card its first run began with. While the newest run is still going, every new version goes to it, as before.

The next run's trigger key is `<mount>:<upstream id>:recurrence:<n>`, counted with the recurrences of a fixed card that was seen again (see [Configuration](../reference/configuration.md#feeders)). Comments and answers on the card reach its newest run, a closed card cancels it, and each run keeps its own comments on the card, so the next run never replaces what an earlier one said. An incident or report that is seen again follows the recurrence rule instead.

A feeder that reads only the cards assigned to EDGAR, such as the Linear extension with `assigned: 'me'`, never sees a card that was handed to a person, so handing it back alone starts nothing. Edit or reopen the card to run it again.

Some feeders name the request that asks for each version, such as the GitHub review feed, which names a pull request's head commit or the comment that mentioned EDGAR. For such an item, only the request counts: once the newest run has ended, a version with a new request starts the next run, and one with the same request starts nothing, whatever else changed. A version with a new request that arrives while the newest run is still going is not stored, and the feeder offers it again on a later poll, so it starts the next run once that run has ended.

## A card can move to another project

A team card that reached the wrong project moves to the project that holds its code. Triage or the planner names the project and a proof: a file in one of that project's repositories and one line of it, which EDGAR reads on the default branch through the forge before it moves the card. Any project of the workspace that is not archived can take the card, whether or not it reads the card's feeder. The card moves at most 3 times, counted as the other projects that ran it, and never back to a project that already ran it. A replay never moves its card.

Where the moved run starts depends on the project it moves to:

- **A project that reads the same mount.** The run starts under that project's own `[[feeders]]` entry, which must be active, have the same `workflow` and `tracker`, and take the card as the team's: `trust = "team"`, or for a person's card, a feeder whose `team_authors` takes the author. A project whose entry for that mount is paused or refuses the card does not take it.
- **A project that reads no feeder of that mount.** The run starts under the feeder entry that brought the card, which stays the owner of its item and its card. The run's settings keep that entry's name and its project as `feed_project`. The card is filed on that entry's `tracker`, and the card moves by that entry's `statuses`, as it would have in the first project. The entry's trust rules already took the card as the team's, so the run keeps the `feeder_team` mode, and a retry decides its trust again by that entry's rules.

In both cases the moved run stays part of its card. A closed card cancels it, also once the card has left the feeder's filter, since EDGAR keeps reading the cards of unended runs by id. A person who takes the card cancels it. An answer on the card reaches its open question, a comment on the card or on its pull request revises it, a comment on a declined or failed run starts the card again unless a run of the card is still going in either project, and a mention of EDGAR starts its answer run, all in the project it moved to and under the same feeder entry, so the card keeps moving by that entry's `statuses` and its notices stay in the card's thread. A later version of the item starts its next run there, under the same feeder entry, and a new request ends a moved run that waits on a person. Findings batch only with runs under the same feeder entry, never with a same-named entry of another project. A pause's allowance of the card follows the run. A `feed_project` that is not a project id counts as no move.

The project the card moved to keeps its own rules: its `[approvals]`, its protected paths and its never_edit paths apply to the moved run as to any of its runs.

A decline because the code is in another project is not an answer. Triage and the planner say so with `"elsewhere": true`. Such a decline goes back once, also when no project can take the card. Triage then moves the card with a proof, works it here, or declines it with facts that show no change is needed anywhere; a second decline with `"elsewhere": true` is worked here. The planner's second such decline ends the run declined.

Limits:

- A project whose repositories are not listed with an owner and a name cannot take a card, since no proof can name them.

## Titles that arrive as JSON

When a feeder gives an item a title that parses as a JSON object or array, such as a raw log line, EDGAR takes the item in with a short summary as its title: the first of `title`, `summary`, `message` or `name`, also one level down, else the compact text cut at a word within 80 characters. The original title, bounded like any title, leads the body. A title that is not valid JSON, or a title such as `[Bug] Export fails`, stays as it is. Every message headline then shows the summary. Changing how text is cleaned never counts as a person's edit, so it starts no run.

## Run states

| State       | Meaning                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `pending`   | Waiting in the queue for a worker.                                                                      |
| `claimed`   | A worker took it and holds its lease.                                                                   |
| `running`   | A step is running.                                                                                      |
| `waiting`   | Waiting for a person, a signal or a time.                                                               |
| `succeeded` | Done.                                                                                                   |
| `failed`    | A step failed for good.                                                                                 |
| `cancelled` | A person stopped it, or its card was closed upstream.                                                   |
| `parked`    | It crashed or lost its lease too many times. A person can retry it or send it back to an earlier stage. |

## Trust

EDGAR treats a work item's text as data, never as instructions. It also decides how far a run may go from who wrote the item:

- An author whose email has an `operator` or `admin` role in the project, in `[access]`, starts a **team run**.
- Any other author, a `viewer` included, starts a **read-only run**. A read-only run may answer with a plan on the item, but it never checks out code, pushes or opens a pull request. Once it answers, it ends `cancelled` with `error_flow_read_only`, shown as declined, not as a failure.
- An item the tracker assigned to EDGAR's own account starts a **team run**, whoever wrote it: assigning a card to EDGAR is how the team hands it work. On Linear, EDGAR's account is the user that owns `LINEAR_API_KEY`, so anyone who can assign issues in the teams it reads can start a team run.
- An incident from a log feeder (`docker`, `google-cloud-logging` or `uptimerobot`) or from `edgar-self`, a Dependabot alert from a github mount with `feed = "dependabot"`, or an `aikido` or `vanta` finding, whose `[[feeders]]` entry sets `trust = "team"` starts a **team run**: a machine wrote it about your own services or code. This never applies to an item a person wrote. The finding text stays fenced as untrusted data inside the prompt, so it never becomes an instruction; `trust` decides only whether the run may push a branch and open a pull request, and a person still merges.
- An item whose author id starts as the `team_authors` of its `[[feeders]]` entry names starts a **team run**: people signed in to your own product. See what that opens in the [configuration reference](../reference/configuration.md#feeders).
- An item written by EDGAR's own accounts, or carrying EDGAR's hidden marker, is **dropped**, so EDGAR never wakes itself. So is a comment whose id EDGAR got back when it wrote it, whichever mount or key reads it, and a card EDGAR filed, which it records when it files it, whichever mount reads it. EDGAR still keeps what a filed card says, so a person's edit to its title or description reaches the card's next run; see [replies to EDGAR](workflows.md#replies-to-edgar). The one exception is a card EDGAR filed for an incident that a person then handed to EDGAR, by assigning it to EDGAR's account, or, on a feeder that reads only cards assigned to EDGAR, by asking EDGAR in a comment to take it: it starts a team run, marker or not. Deleting the card's marker does not hand it over.

On a GitHub feed, EDGAR also matches the author's numeric GitHub id against `github_id` in the grants. It never trusts a display name.

A retry decides again, from the run's item, by the grants as they stand at the retry. A `github_id` an Admin added since makes a retry of a read-only run a team run, and a grant removed since makes a retry of a team run read-only. A retry from a later stage whose trust changed this way is refused with `error_run_trust_changed`: retry it from the start. A run with no item, such as one started from the web or Chat, keeps its trust. A run stored before this release kept only its author's id, so a retry can make it a team run but never read-only.

A retry of a run of a card whose feeder reads who has a card, such as a Linear feeder with `assigned: 'me'`, first reads who has the card now. When the card is not assigned to EDGAR, and no run of the same retry chain handed it to whoever holds it now, the retry is refused with `error_run_card_not_edgars`. When the tracker cannot tell, the retry is refused with the tracker's error. Either way nothing starts. See [Linear](../guides/linear.md#taking-cards-the-way-a-single-queue-does).

A retry from the checks stage (`verify`) works in the checkout of the run it retried, with its work and the commits its review rounds saved, and goes on from the last round instead of starting from a fresh checkout. The review stage itself cannot be retried from, since a run always enters it by a jump from the checks. Before the retry's first step, edgard puts the checkout back once at the commit the stage saved last and removes untracked files, so the retry starts exactly from there; when the stage saved none yet, it takes the checkout as it is, with the change in it, and removes only the untracked files written after the checks recorded the change, such as a check's output or a reproduction. A retry from a later stage gets a fresh checkout, since the fixes CI and revisions pushed were never saved in the old one. This holds only under a sandbox that protects the checkout's history (see [Sessions and sandbox](sessions-and-sandbox.md)); under any other, a retry gets a fresh checkout. A failed run keeps its checkout for `slot_days`. Once it is gone, as when the sweep removed it or the retry runs on another worker, the retry is refused with `error_retry_checkout_gone`: retry from the start. While another run of the same retry chain has not ended, a retry from the checks is refused with `error_run_retry_busy`, since both would work in one checkout. A retry or a return to an earlier stage is refused with `error_run_branch_busy` while a revision of the run, or a review that claimed its branch, still pushes to its pull request.

## Where a person decides

- A person merges every pull request. The `card.to-pr` workflow ends when the pull request is merged or closed, and waits up to 14 days for that. When the pull request conflicts with its base meanwhile, EDGAR merges the base branch into it, never a rebase, and waits again. A project with [`[releases]`](../reference/configuration.md#releases) waits after the merge until the fix runs where it deploys, as the project names it now, then tells the card. Meanwhile the run reads as merged and waiting for the deploy, and lists show it with the finished runs, not with the work in progress.
- When the implementer or review loop stops making progress, the run ends declined and the card says why. A stuck CI loop waits for a person with no time limit. Nothing gives up silently.
- A run never opens a second pull request for a change another provably makes on every line it changes. When that change is still open, another open run of the project that reached its branch first, or an open pull request of the repository whoever opened it, the run follows it: the card hears once which change it follows, named by its card as [How EDGAR names another card](#how-edgar-names-another-card) says, and the run checks again every 30 minutes with no limit, keeping the card in `review` while that change's pull request is open and in `working` before. When that pull request merges, the run ends covered and its card moves to `testing`, as a merge moves it. When it closes without merging, or the other run ends with no pull request, the run makes the change itself and the card goes back to `working`. A run ends as covered at once when the change is a pull request merged since the run's base, its card moving to `testing`, or one closed without merging in the last 30 days, unless a team member asked again on the card after it closed, naming that pull request. It ends declined with `error_change_covered`, and its card links that pull request, so a person reviews one pull request, not two. An open run that changes some of the same lines differently makes the run wait, checking every 30 minutes for up to 3 days; when that run's pull request merges, the run starts again from the new base and makes only what is left. The same check runs once before the first review round, so a covered run pays for no review, and again before the branch. A forge that cannot be read never stops a run.
- Answering a question and deciding an approval always need a signed-in person. The local service account may not do either.
- `edgar runs stop`, `edgar runs retry` and `edgar runs return` let an operator move a run by hand.

## How EDGAR names another card

Wherever EDGAR names a run's card to a person, it uses one rule, in this order:

1. The card EDGAR filed on the tracker for that run, by its key and link, when it filed one.
2. Otherwise the card itself, by its key and link, when a person wrote it.
3. Otherwise only the card's title. A finding a machine wrote, such as a log incident or a scanner alert, is never named by its own key or page, which may be a query over a whole project.

A key and link are shown only where the card lives. Text EDGAR posts on a mount, such as a comment on a card or an issue, or a pull request's body, names another card by its key and link only when that card lives on the same mount: the tracker its filed card is on, or else the mount its item came from. Anywhere else it names the card by its title alone, so a card of a private tracker never shows on a public issue. Notices and the web console are for your team, so they follow the rule above wherever the card lives.

The same holds for text an agent writes, which may quote a key or a link it read. Everything EDGAR posts on a forge passes one filter where the forge is built, whoever wrote it: a commit message, a pull request's title and body, a review and its notes, a reply in a note's thread, a review's withdrawal, a comment on an issue or a pull request of that forge's mount, and the note a finding is closed with, such as a dismissed security alert's. The filter applies to a repository the forge does not say is private: a public one, or one whose visibility the forge cannot tell, so it fails closed. A private repository's text passes whole, so its pull request keeps the card's key in its title and links the card, as above. The forge's word on a repository is kept for 10 minutes; a lookup that fails is asked once more after a short pause when the forge says retrying can help, and a failure is never kept, so the next write asks again. The filter drops every key of another tracker, such as `ABC-123`, in prose and in inline code, and every link to a card of another mount: a link on a host another mount declares in its `links`, or a link that holds such a key, unless it is on the forge's own host. A markdown link to such a card keeps only its words. A tracker names the prefixes of every key of its workspace, such as `ABC`, read from the tracker when a write first needs them, never when the mount is built, and read again once an hour old; a failed read keeps the last good list. Every tracker must declare its prefixes; one whose cards never take a key's shape declares none. When no read of a tracker's prefixes has succeeded yet, that one write drops any text of a key's shape, apart from standard names such as `UTF-8`, `SHA-256`, an ISO or RFC number and a security advisory's id, and the next write reads again. Text of a key's shape that no tracker declares, such as `AES-256-GCM`, `CWE-327` or `TLS-1.3`, stays, and so do the forge's own references, such as `owner/name#12`, and its own links. A card filed on the forge's issues goes through the same filter. Apart from this filter, the workflow drops links to a fixed list of well-known tracker hosts from what it writes, wherever it goes. Code a session writes is never filtered: a review's suggested code, a fenced code block in a comment, and the files of a commit, their code comments included. A comment posted on a tracker that is no forge, such as the card's own private tracker, keeps its keys and links.

This holds for the other open cards triage and the planner read, and so for the reasons they write, such as a duplicate's, which go where the run's comments go; for the open run a covered run names; for the other findings of a batch listed under "Also fixes"; for the card a private repository's pull request names; for the ticket of a run in the web console's runs list; and for the cards of a release's notes. A notice names its own card by the same rule, and keeps the item's page as its original finding, unless the run's settings cannot be read.

## Replays

An Admin can replay a past `card.to-pr` run of a card with `edgar runs replay <runId> --expected-version <n>`, or `POST /v1/runs/:runId/replays`. A replay runs the card again on the current code, to measure what a change to EDGAR does to cost and quality. Each replay is a new run of the same card:

- It starts from the card as its first run read it, with a fresh budget, at the base commit the replayed run's checkout was made at, so every session, triage and planning included, reads the same tree. A run that never made a checkout cannot be replayed (`error_run_unpinned`).
- It keeps the replayed run's settings, such as its feed and trust, and works under the current workspace's knobs, stages and limits.
- It writes nothing outward: no comment, status, label or close on the card, no message in chat or by email, no review request on the forge, and no question to a person. It still reads the forge and the card.
- It ends before any branch, with the change, the review's findings and the verdict kept in its state. It ends `succeeded`. With the verifier off (`[stages.vet] enabled = false`), it ends at the same point, with a `ship` verdict.
- When triage decides the card only asks for a review of a pull request, the replay asks the forge for none and ends as a review the forge could not take: `cancelled`, declined.
- Triage checks a commit a decline cites against the replay's base, not the default branch now.
- A question ends it `cancelled` with `error_replay_asked`, and the question stays on its page. An answer EDGAR gives itself does not stop it.
- It is not one of the card's runs: it never holds, starts, ends or is ended by the card's real runs, a real run's triage never sees it, a comment on the card does not reach it, it never moves the card to another project (`error_replay_not_movable`), and its failure is not reported as one of EDGAR's own faults. Each person's daily summary leaves it out. Its own triage sees the other cards whose runs started before the replayed run and are still unfinished, so a card closed since is not listed; when the replayed run is gone, it counts from the replay's own start.
- Spend caps and claim holds apply as to any run. While new work is paused, it starts only when the pause allows its card, as `edgar pause allow` does for the card's real runs, also after the card moves to another project.

A retry of a replay is a replay too, and only an Admin starts one. A replay of a replay names the first run it replays.

A client's repeat of the same request starts a second replay: replays are not deduplicated.

## Release notes

A project with [`[releases]`](../reference/configuration.md#releases) gets release notes, built from what EDGAR already records. A release is a commit the releases extension reported running in an environment when a card's fix went live there, dated by its first deploy. Each release lists the cards it shipped:

- A card whose fix went live goes into the release it went live with. When fleets run different builds, that is the build of the fleet that took the fix last.
- A merged card with no word that its fix went live, such as one whose wait ran out, goes into the first release deployed after its merge. A card merged after the newest release is in none yet.

Each card says why it changed (its title), what changed and its impact (the plan's summary, risk and reason), and whether it breaks existing use, with what a user changes to move to it. The planner sets `breaking` and `migration` in its plan. A plan made before those two existed counts as not breaking. Breaking changes come first in each release, then the rest by merge time.

`edgar releases --project <slug> [--environment <name>]` reads them, newest release first, 10 at a time, and the `releases_list` tool reads the same over `/mcp`. An extension can show them on a screen of its own, which reads the same route as the person who opens it. See [Screens and routes](extensions.md#screens-and-routes).

## What survives a crash

Every state change is one database transaction with a journal line. A worker holds each run under a lease that it renews. When a worker dies, its lease runs out, and the reaper puts the run back in the queue. Another worker takes it from the last stored step. See [Workflows](workflows.md#how-a-step-survives-a-crash).
