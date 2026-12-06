# GitHub

The `github` extension connects EDGAR to GitHub with a token, or as a GitHub App, and fills three slots, a feeder, a tracker and a forge, and offers agents one read-only tool, a code search.

## What it does

- **Feeder.** What it reads depends on `feed`:
  - `issues` (the default): the issues of up to 25 repositories, as work items.
  - `dependabot`: the repositories' Dependabot alerts, one work item per alert. See [Dependabot alerts as work items](#dependabot-alerts-as-work-items).
  - `pulls`: pull requests that people hand to EDGAR for a review. See [Review people's pull requests](#review-peoples-pull-requests).
- **Tracker.** It writes comments, labels, status and the "seen" reaction back to an issue.
- **Forge.** It makes branches, commits and draft pull requests, reads and reruns checks, posts reviews and marks a pull request ready. It never merges. See [The forge](#the-forge).
- **Code search.** A read-only tool, `search_code`, that searches the code of the workspace's repositories. See [Code search for agents](#code-search-for-agents).

### Issues as work items

- The feeder visits the repositories in turn, one page per poll. It drops pull requests: only issues become work items.
- A label `priority:urgent`, `priority:high` or `priority:low` sets an issue's priority. An issue with none is normal. See [which run is claimed first](../concepts/work-items-and-runs.md#which-run-is-claimed-first).
- An item's author id is the numeric GitHub user id. Add `github_id` to a grant in `[access]` so EDGAR knows the author. See [Configuration](../reference/configuration.md#access).
- When a person opened the issue, the ready notice and the comment EDGAR leaves on the issue say the pull request was opened on their behalf. They name the person by the name GitHub shows, or else their login. An issue a bot opened names nobody.
- A run's question is posted as a comment on its issue, with its answers in words. A team member answers by replying on the issue with one of the answers as the first line, and any instruction on the lines after it. The web app works too. The first answer wins. A reply with only an instruction means one more round where the question offers one, and leaves any other question open.
- A comment on an issue or pull request whose words open with a mention of an account or team other than EDGAR's own, as `@login` or `@org/team`, and never name EDGAR, is talk between people unless it names one of the feeder's `mentions`, so it starts no run. Mentions inside code, a code block or a quoted line do not count. The feeder reads EDGAR's account once when a comment opens with a mention. GitHub does not say who started the thread of a reply under a line comment, so such a reply is not told apart by its thread. See [`[[feeders]]`](../reference/configuration.md#feeders).
- A team member's review that asks for changes on a pull request EDGAR opened works as their comment on it would. While the run waits for the merge, it starts a revise run with the review's text and each of its line comments, with the file and line each is on. An approval or a plain comment review starts nothing.

### Dependabot alerts as work items

Mount the extension a second time with `feed: 'dependabot'`, and point a feeder at that mount. The steps are in [Set it up](#set-it-up).

- Each alert is one work item. The title is the advisory summary and the package. The body holds the severity, manifest path, vulnerable versions, first patched version, advisory ids and a link to the alert. The advisory's description is fenced as untrusted data. The severity sets how soon the card wants work: `critical` is urgent, `high` is high, `medium` is normal and `low` is low.
- A dismissed or fixed alert closes its item. Only alerts that change after the feeder starts start runs.
- Each alert carries the label `svc:<repository name>`. When several projects read the mount, the alert goes to the project with that name or alias. See [`[routing]`](../reference/configuration.md#routing).
- An alert's author is `finding:dependabot:<owner/name>`. No person wrote it, so by default it starts a read-only run. Set `trust = "team"` on the feeder to let alerts start team runs that may open a pull request. A person still merges.
- Every alert is a dependency to move. With `batch` on a team feeder, the alerts of one sweep for a project share one run and one pull request. Each alert also names its repository, ecosystem and package as a fix target, such as `hello-world|pip|django`, so triage can tell an alert another run already fixes. See `batch` and fix targets in [`[[feeders]]`](../reference/configuration.md#feeders).

### Close an alert on a person's word

Sometimes the team decides an alert needs no change: the risk is accepted, the advisory is wrong, or the code does not use the package. Set `upstream: true` on the alerts mount to let EDGAR close the alert on GitHub when a team member says so.

- A team member asks in chat, about the alert's run, for example: "We accept this risk: the parser only reads our own files. Close it in Dependabot." The answerer reads the request in their words; nothing looks for a fixed phrase.
- An outside author's words never close an alert. EDGAR closes the alert only when the reason it was given appears in that message itself, spacing and case aside. Words that come from the alert or the card can never close it.
- EDGAR dismisses exactly the alert the run came from, never one the message names. The person's words become the dismissal comment, cut to the 280 characters GitHub takes.
- The reason is `tolerable_risk`. It is `inaccurate` or `not_used` when the person says the advisory is wrong or the package is not used.
- The dismissal is owed through the outbox in the same transaction as the answer, so it is retried after an outage and never lost.
- Before it dismisses, EDGAR reads the alert. An alert that is no longer open is left as it is. One that changed after the person decided, such as one reopened since, is left open with `error_github_alert_changed`.
- Triage, or the planner when it declines the card, may also propose the close itself, when it checked in the code that the whole finding is wrong (`inaccurate`) or names what the code does not use (`unused`). It quotes 1 to 5 lines of the project's own repository that show the code it checked. EDGAR reads each file on the default branch, and closes the finding itself, with that note, only when every quoted line is there and every commit it cites is on the default branch. The lines must quote every file the finding names, a line in the file itself or, when that file is a manifest or lockfile, in another manifest beside it, such as the package.json beside a yarn.lock; a finding that names none is never closed by EDGAR. Each alert names its manifest. A file it cannot read closes nothing, and a forge that is down is tried again later. A run that carries a batch of findings closes only those whose own files the lines quote, and works the others. The comment on the card lists the lines the close rests on. EDGAR says on the card what it decided and why. A close EDGAR cannot take goes back to triage once with what failed, and when the second answer still does not hold, EDGAR works the finding instead of asking anyone. A close EDGAR decides dismisses the alert as `inaccurate` or `not_used`.
- EDGAR also dismisses an alert as `tolerable_risk` itself, but only when the alert has no first patched version and the quoted lines show the vulnerable code is never reached in the project. An alert with a first patched version is never dismissed by EDGAR, for any reason: the run upgrades to the fixed release instead. A batch is dismissed this way only when every alert it carries qualifies. Only this extension takes such a close; EDGAR never accepts a risk for a scanner that does not offer it, such as Aikido or Vanta. A run that still waits at the close question of an earlier release closes the finding when a person chooses **Close it in the scanner**, and their own words beside that choice replace the note. An alert that changed since the run started is left open.
- When the dismissal fails for good, the alert stays open, and the run's page shows why. An item from a mount without `upstream: true` is not closed, and the answer says so.
- Once a close is delivered, EDGAR keeps the decision for this mount, by the alert's repository, advisory id and manifest. When a later sweep opens a newer record whose findings all have a kept decision, EDGAR owes the same close again, with the same words and reason, instead of starting a run. The poll's log lists such items as `renewed`. A record with any finding nobody decided starts a run as before.
- The [Aikido](aikido.md#close-a-finding-on-a-persons-word) and [Vanta](vanta.md#close-a-finding-on-a-persons-word) extensions close a finding the same way.

### Review people's pull requests

Mount the extension again with `feed: 'pulls'`, and point a feeder that runs `pr.review` at that mount. A person hands a pull request to EDGAR in any of the ways the mount turns on. Any one of these four options is enough:

- `review_label`: the pull request carries this label.
- `review_requests: true`: the pull request asks EDGAR's own account for a review. This works with a token. GitHub does not let a pull request ask a GitHub App for a review.
- `review_teams`: the pull request asks one of these teams for a review, named by their slug, such as `['platform-reviewers']`.
- `review_mentions: true`: a person comments on the pull request with `@<account> review` as the first line that is neither blank nor quoted, in any case. `<account>` is EDGAR's own login, without `[bot]` for a GitHub App, such as `@acme-edgar review`. A comment by a bot or by EDGAR's own account starts nothing, and so does a mention on an issue that is not a pull request. This is how people reach a GitHub App, which cannot be asked for a review or assigned.

How a review goes:

- Each pull request is one work item. An open draft is offered once a person hands it over by the label, a review request or a mention, as a card does when it asks for a review; a draft nobody handed over is not.
- A pull request from a fork is offered when it is handed over, but never checked out: its review stops at once and says on the pull request that EDGAR reviews only pull requests from a branch of the repository itself.
- Each review answers one request. While the label or a review request hands the pull request over, the request is its head commit, so a new push starts a new review once the last one has ended. A new mention is a new request too. The same request starts nothing again, and EDGAR's own fixes pushed to the pull request start no second review, even when a mention or a card asked for the review. A new mention written after EDGAR's push asks for a new review of it.
- A request that comes while a review of the same pull request is still going waits, and starts once that review has ended. A review that waits for its author's answer ends instead, and the new request starts at once.
- The item's version is the time the pull request last changed. A merged or closed pull request closes it, and ends a review that still waits on it, even when no label or review request hands it over any more.
- A team member's pull request is reviewed, even when its checks fail. An outside author's pull request, such as one from Dependabot or Renovate, is not reviewed, and EDGAR says so on it: "I did not review this: its author is not on the team", with how to fix it. Add the author's numeric `github_id` to their grant in `[access]`; a new push, a new review mention or a retry of the run from its page then starts a review. A review of an outside author's pull request is not yet built. See [the pr.review workflow](../concepts/workflows.md#the-prreview-workflow).
- EDGAR fixes first. After the review, it fixes every finding it upheld, behaviour changes and large fixes included, runs the project's checks, and pushes one commit to the pull request's own branch, without asking anyone. It never merges, approves or forces a push. A finding on a protected path, such as `.github/**`, `CODEOWNERS`, EDGAR's own configuration or a path the project protects, is never fixed without a person: EDGAR asks about it instead. This is the default review level, Just fix it.
- How much EDGAR fixes before it asks is the choice of the pull request's author. Each member picks their own review level in Settings › Notifications, under Pull request reviews, or with `edgar account notifications review --level <level>`: Just fix it (`just_fix_it`), Ask me about blockers (`ask_blockers`: EDGAR fixes the rest and asks before it touches a blocker), Ask me about everything (`ask_everything`: EDGAR asks before every fix) or Review only (`review_only`: EDGAR reviews and pushes nothing). EDGAR reads the level when it plans each review, so a change applies to the next review. It finds the author's level through the grant in `[access]` that links the author's `github_id`; an author no grant links, or a member who picked none, is at Just fix it.
- EDGAR posts what it found as one review on the pull request, after the fix. Every finding is marked "Fixed in" and the commit, or "Open". When nothing was pushed, because a check failed after the fix, the checks could not run, the fixer refused or EDGAR could not catch up with the branch, the review says so, with every finding open. Every finding, the checks that did not pass, and those still running when EDGAR reviewed, are listed in the review's text, each in its own sentence. An open finding on lines of the change is also a note on those lines, with a one-click suggestion whenever the fix fits in those lines. A fix that needs another file or other lines is described in the note instead. Findings are numbered F1, F2 and on.
- The review asks for changes while an open finding is a blocker, and only comments otherwise. EDGAR never approves or merges a pull request.
- When findings are left to ask about, EDGAR then asks, in a comment, which of them to apply. When none is, it asks nothing, and the review is its last word. Reply with one of these on the first line: `Apply all`, `Apply` and the finding ids, such as `Apply F1 F3`, or `Skip`. The web app and chat show `Apply all` and `Skip` as buttons. A mention or marks around the answer change nothing: `@edgar Apply: F1.` reads as `Apply F1`. Ids can be joined by `and` or `&`, as in `Apply F1 and F3`. Words after `Apply all`, such as `Apply all, thanks`, change nothing, unless they take findings out, such as `Apply all but F2`. An `Apply` that names an id the review does not have, or takes findings out of `Apply all`, is not applied: EDGAR lists the review's ids and asks again. Plain words count too, with case and marks aside: `fix it`, `fix`, `yes`, `do it`, `go ahead`, `apply` or `ok` alone apply every finding asked about, and `skip`, `no` or `leave it` alone apply none. `only F1` applies F1, and `not F2` or `skip F2` leaves F2 open and asks no more about it. EDGAR reads these words itself, with no model.
- Committing a suggestion yourself with GitHub's "Commit suggestion" button moves the branch. In a review started by a mention or a card, EDGAR applies the next `Apply` on top of the new commit, which it does not review. A review started by the label or a review request that waits for an answer ends, and a new review of the new head starts.
- Only the pull request's author or a workspace Admin can approve. An answer from the web app or chat counts as the author's when the person's grant in `[access]` links the author's `github_id`. An answer from a comment, the web app or chat counts as an Admin's when the grant that links that `github_id` names a member whose workspace role is admin. An answer written as a review's own text, such as a review submitted as Comment that says `Apply all`, counts like a comment; EDGAR reads the reviews of each open pull request it was handed once per poll, and never its own. An answer from anyone else is refused, and the question is asked again. An answer the author writes while EDGAR is busy answering someone counts when EDGAR is done, and so does one the author writes at the same moment as a refused or unclear answer.
- A reply under the note of one finding is about that finding alone. A reply whose first line reads `Apply`, `fix it`, `yes` or another word that approves, with any mention, case or marks around it, applies that finding. A first line of `Skip`, `no` or `leave it` leaves that finding open, and EDGAR asks no more about it. The lines after it are the author's words for the fix. Only the author or an Admin can approve this way too. A first line that answers the whole question, such as `Apply all` or `Apply F2 F3`, reads there as it does in the conversation.
- When such a reply wakes the review, EDGAR also reads the author's other replies since it last read the pull request. It applies every finding applied under its note, together with any `Apply` in the conversation. A reply under a note written after that read waits for the next question.
- Any other reply under a finding's note is a question about it, read as `About F2:` and the reply. A reply under a note that is not one of this review's findings is read as an ordinary reply.
- Any other reply, from anyone on the team, is a question for EDGAR. It answers on the pull request, posts a changed suggestion in the note's thread or as code in its answer, and asks again. After 10 exchanges it stops.
- A comment that mentions EDGAR when no review waits on the pull request is a question, answered by `card.answer`. A team member's question is answered from a checkout of the pull request's head commit, the code under review. The answerer also reads EDGAR's newest review of the pull request: each finding's id, severity, file and lines, summary and why, and whether the author applied it. A question asked in a line comment's thread is answered in that thread; any other question is answered on the pull request.
- For the findings it asked about, EDGAR applies only those the author chose, runs the project's checks, and pushes one commit to the pull request's own branch. It pushes nothing when a check the change made fails, and says so. It replies "Applied in" and the commit in each applied note's thread, all of a round's replies as one review, so the pull request's timeline shows one event, and it resolves those threads, so applied findings collapse. When GitHub refuses that review, each reply is posted on its own instead. Once no blocker is open, EDGAR dismisses its own review that requested changes, with "The blockers are applied in" and the commit, so it no longer blocks the merge. It never approves. When the branch's protection lets only some people dismiss reviews, GitHub refuses, and EDGAR goes on without a word.
- The review stays open while findings remain that are neither applied nor skipped. After each push, EDGAR reads the author's answers written during the fix. An `Apply` there, such as one under another note, is applied in another round, pushed on top of EDGAR's own commit. Otherwise EDGAR posts one line with what it applied in which commit and which findings are still open, with how to apply or skip them, and waits for the author again. A later `Apply` wakes it within 24 hours of the question. A question nobody answers in 24 hours closes: EDGAR comments that no answer came, names the findings still open, and the review ends. An `Apply` of a finding already applied gets "F1 is already applied in" and its commit, and no second fix.
- When someone else pushes to the branch before or during a fix, EDGAR catches up: it checks out the new head with its base merged in, runs the checks there, fixes the same findings on it, and pushes onto it, never forced. It does not review the newer commits, and its last words name the commit it reviewed and say so. A finding the newer commits already fixed is applied with nothing to change. EDGAR catches up at most 3 times in a review. Past that, or when the pull request was closed or merged, conflicts with its base, or comes from a fork or a protected branch now, EDGAR pushes nothing and says why.
- EDGAR's own push does not count as a moved branch: before each round it compares the branch with the last commit it pushed.
- The review ends when every finding is applied, on `Skip`, which leaves the rest open, after 10 exchanges, or when the pull request is merged, closed or gets a new request. Its last comment sums up what each round applied and what stays open, and says the review is done. An `Apply` written after that reaches no review, so ask for a new review to change more.
- `tracker` names where the review's card is. Set to the same mount, the review has no card, and everything it says is on the pull request. Set to a tracker of another kind, such as a `linear` mount, every review gets a card there, as the items of a `card.to-pr` feeder do, with the same team, assignee and `label` rules: one card per pull request, filed for its first review and used again by every later review of it. When the pull request's title or its branch names a card of that tracker by key, such as `ENG-412` or a branch called `jo/eng-412-footer`, the review uses that card and files none; the title counts first, then the branch, and the description only when it names exactly one key. A key counts only when its prefix is one the tracker declares, such as a Linear team's key. EDGAR looks the key up on the tracker and keeps the card's own id, so the review writes to the card by its id. It asks the tracker only about a pull request whose review is asked for, keeps each answer for an hour, and asks a tracker about at most 20 cards in one poll, not counting answers it already holds; the rest wait for the next poll. Once a pull request has a card, filed or named, every later review of it keeps that card, whatever its title names then. A key the tracker has no card of gets a card filed as usual. When the tracker cannot be read, the review starts with no card and files none, and a later poll looks again, so a review never files a second card for one its pull request names. While it has no card, the review writes nothing to the tracker, and it says how it ended on the pull request.

A card the pull request names belongs to a person, so the review treats it gently. EDGAR never changes its assignee and only moves it forward: to working and to review, never back to waiting and never to done. A card a person completed is never moved. While a run started from the card itself is still live, the review leaves the card's status alone and only comments. A team member's comment on a named card never answers the review or starts it again; answers keep coming through the pull request. A filed card wears the feeder's `label` and links the pull request, and a later review moves it from review back to working.

How every review ends is also said on the pull request, as well as on its card.

- The card moves with the review, by the `statuses` of the project's feeder of the tracker's mount: to working, handed to no one, when EDGAR starts the review, to waiting, handed to the person who asked, while it asks the author, back to working when an answer comes, and to review once the review is done. A review that stops moves it to waiting, handed to the person who asked, or to nobody. It never moves the card to done. An outside author's review never moves a card.
- The review's own comments, its questions, and why a review stopped always go to the pull request. When the engine itself ends a review, such as on a deadline, the card hears why.

A card can ask for a review too. When a card assigned to EDGAR asks only for a review of one open pull request in a repository of the workspace, `card.to-pr` adds the `edgar-review` label to that pull request and posts one comment there saying a card asked for a review. It tells the card that the review and its questions are on the pull request, and ends done without changing code, the run's page linking that pull request. That comment is a new request, so the review runs again even on a commit EDGAR already reviewed, with or without `review_mentions`. The review then runs as if a person had asked, so only the pull request's author or a workspace Admin approves its changes. Set `review_label: 'edgar-review'` on the reviews mount for this; a mount that names another label never sees the request. A pull request outside the workspace's repositories, one that is closed, a card that links no pull request, or a forge that cannot be asked for a review goes to a person with the reason.

### The forge

- It makes branches, commits and draft pull requests, marks a pull request ready, and turns one back into a draft when a later decision on a new head holds it. Marking a pull request that was merged or closed meanwhile ready or a draft changes nothing and is not a failure. `openDraft` always opens a draft.
- It adds the `labels` of a project's `[[repositories]]` entry to each draft pull request it opens, or finds again after a crash. See [Configuration](../reference/configuration.md#repositories).
- It reads check runs and commit statuses, and reruns a failed check. A GitHub Actions check is rerun through its job, since GitHub lets an app rerequest only its own check runs.
- An App whose installation has no write on Actions, or on Checks for another app's check, is never asked to rerun. EDGAR reads the installation's grants from its token. It pushes one empty commit, "Run the checks again", on the run's own branch, which runs every check of the pull request again. The commit carries an `Edgar-Call` trailer, so a retry after a lost answer finds it and pushes no second one. A squash merge drops it. When GitHub refuses that commit too, the check counts as having spent its reruns.
- A check that still fails after its reruns goes to the `fixer` agent.
- Each rerun writes a `github rerun` line to edgard's log: the repository, the check, the path it took, the installation's grants on Actions and Checks, and the failure's code. The path is `actions.rerun_job`, `checks.rerequest`, or `refused` when the grants allow neither. A token mount shows its grants as `token`.
- It posts a review on a pull request, which comments or asks for changes and never approves. The review has a note on each line range it has a finding on and, where it has replacement code, a one-click suggestion. It also replies inside a note's thread, with a new one-click suggestion when it has one.
- When GitHub refuses a note on a line outside the pull request's diff, such as on a renamed or binary file, EDGAR posts the review again under the same marker with no notes. Each note's text and suggestion is added to the review's text.
- It says which commit a merged pull request merged as, whether an open pull request conflicts with its base, and whether one commit holds another, by GitHub's compare. It says whether a repository holds a commit named by a full or short id, by reading that commit: GitHub's 422 means it does not. A 404, a repository the token cannot see, and any other failure mean EDGAR cannot tell.
- A merge commit, which brings the base branch into a pull request that conflicts with it, is made through the Git Data API with both parents. It moves the branch without force.
- It can close a pull request without merging it, and takes one already closed or merged as done. Closing a run's own pull request when a person cancels the run is not yet built.
- It reads a file of at most 1 MiB on a repository's default branch, so a move by triage or the planner that names a file and a line as its proof is checked before the card moves.
- The first push of a card run lays every commit its review rounds saved, the change and then each pass of review fixes, through the Git Data API, each on the one before, and moves the branch once, without force, so the pull request's checks run once.

### Code search for agents

Each mount offers the tool `search_code`, which an agent calls as `<mountId>__search_code`, such as `github__search_code`. A session holds it when its `AGENT.md` lists that name under `tools`, its run's mode lists it in [`[modes]`](../reference/configuration.md#modes), and its runtime can offer extension tools. Claude Code and the Claude Agent SDK can; Codex cannot yet. A triage or planner session uses it to find which project's repository holds the code a card names, and the file and line it names as a move's proof.

- It searches only the workspace's repositories: those the mount lists in `repos`, and those the projects' `[[repositories]]` name, unless an entry names another forge mount. It sends one `repo:` qualifier per repository, and refuses a query that holds `repo:`, `org:` or `user:`.
- It answers at most 10 files, each with its repository, its path and the projects that work on that repository.
- GitHub searches the default branch only, and at most 10 code searches a minute. The tool keeps to that limit itself. When the minute is used, or GitHub says to wait, it answers `rate_limited` with the seconds to wait, and sends nothing until then.
- It keeps an answer with hits for its query for 10 minutes, so asking again costs no search. An answer with no hits is never kept, and says that no hits is not proof the code is absent, since GitHub indexes new code with a delay.
- When GitHub refuses the token for code search, it answers `unavailable`, and when GitHub refuses the query, `invalid`. Neither fails the session. GitHub's documentation does not say whether an App's installation token may search code, so an App mount may answer `unavailable`.

## Before you start

You need a GitHub account that can reach the repositories, and one of two ways to sign in:

- **A token.** A fine-grained personal access token or a classic one. See GitHub's [Managing your personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens). It must read issues, write comments and labels, push branches and open pull requests on the repositories you list.
- **A GitHub App.** It acts as its own bot account, so EDGAR's comments and pull requests do not come from a person, and its tokens last one hour. See GitHub's [Registering a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app). It needs no webhook and no callback URL.

An App needs these repository permissions:

| Permission        | Access         | Used for                                                                                                                      |
| ----------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Contents          | Read and write | Branches, commits, and Git fetches of private repositories.                                                                   |
| Pull requests     | Read and write | Draft pull requests, reviews, resolving review threads, dismissing EDGAR's own reviews, marking them ready and back to draft. |
| Issues            | Read and write | The feeder, comments, labels and the "seen" reaction.                                                                         |
| Checks            | Read           | Reading check runs. Write lets EDGAR rerun another app's check alone.                                                         |
| Actions           | Read           | Write lets EDGAR rerun one failed Actions job alone.                                                                          |
| Commit statuses   | Read           | Reading the status of a commit.                                                                                               |
| Metadata          | Read           | Required by GitHub for every App.                                                                                             |
| Dependabot alerts | Read           | Only for a mount with `feed: 'dependabot'`.                                                                                   |
| Dependabot alerts | Read and write | Only for a mount with `feed: 'dependabot'` and `upstream: true`.                                                              |

A `dependabot` mount on a token needs to read Dependabot alerts: on a fine-grained token, the "Dependabot alerts" read permission; on a classic token, the `security_events` scope (`public_repo` is enough for a public repository). With `upstream: true` the token must also write them: the "Dependabot alerts" read and write permission, or the `security_events` scope. Dependabot alerts must be on in the repository's Code security settings.

GitHub creates a label a repository does not have yet when EDGAR adds it, so the token, or the App's Issues permission, must write issues.

## Set it up

1. Make a token, or create and install a GitHub App:
   1. Create the App under your account or organization settings, in Developer settings, GitHub Apps, with the permissions above.
   2. Generate a private key on the App's page. GitHub downloads it as a `.pem` file.
   3. Install the App on the account that owns the repositories, for all of them or only the ones you list. The installation id is the number at the end of the installation's settings URL.
2. Set the variables in the workspace `.env`. With a token:

   ```text
   GITHUB_TOKEN=<your token>
   ```

   As an App, leave `GITHUB_TOKEN` unset:

   ```text
   GITHUB_APP_ID=123456
   GITHUB_APP_INSTALLATION_ID=7890123
   GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----\n"
   ```

3. Mount it in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { github } from '@edgar/extension-github';

   export default defineConfig({
     extensions: [github({ repos: ['acme/api'], label: 'edgar' })],
   });
   ```

4. Point a feeder at the mount in `projects/api/edgar.toml`:

   ```toml
   [[feeders]]
   mount = "github"
   workflow = "card.to-pr"
   ```

5. Run `edgar doctor <workspace>`.

For Dependabot alerts, add a second mount and its feeder:

```ts
github({ repos: ['acme/api'], feed: 'dependabot' }, { id: 'github-alerts' }),
```

Add `upstream: true` to its options to let EDGAR close an alert on a person's word.

```toml
[[feeders]]
mount = "github-alerts"
name = "dependabot"
workflow = "card.to-pr"
```

For reviews of people's pull requests, add a `pulls` mount and a feeder that runs `pr.review`:

```ts
github({ repos: ['acme/api'], feed: 'pulls', review_label: 'edgar-review' }, { id: 'github-reviews' }),
```

```toml
[[feeders]]
mount = "github-reviews"
workflow = "pr.review"
tracker = "github-reviews"
```

Every `github` mount is a forge, whatever its `feed`. So with a second mount, for Dependabot alerts, for reviews or for a second token, the workspace mounts two forges. Set `forge = "github"` on each `[[repositories]]` entry, or `forge` on each project of a preset, so EDGAR knows which mount pushes each repository. Until then `edgard` and `edgar doctor` refuse the workspace with `error_repository_forge_unnamed`.

To read two sets of repositories with two tokens, mount it twice:

```ts
github({ repos: ['acme/api'] }),
github({ repos: ['acme/oss'] }, { id: 'oss', environment: { GITHUB_TOKEN: 'OSS_GITHUB_TOKEN' } }),
```

A feeder then names `mount = "oss"`.

## Options

| Option            | Type            | Default  | Allowed values                  | What it does                                          |
| ----------------- | --------------- | -------- | ------------------------------- | ----------------------------------------------------- |
| `repos`           | list of strings | none     | 1 to 25 `owner/name` entries    | The repositories the feeder reads.                    |
| `label`           | string          | none     | 1 to 50 characters              | Only issues with this label become work items.        |
| `feed`            | string          | `issues` | `issues`, `dependabot`, `pulls` | What the feeder reads.                                |
| `upstream`        | boolean         | `false`  | `true`, `false`                 | Lets EDGAR dismiss an alert on a team member's word.  |
| `review_label`    | string          | none     | 1 to 50 characters              | A pull request with this label asks for a review.     |
| `review_requests` | boolean         | `false`  | `true`, `false`                 | A review request to EDGAR's own account asks for one. |
| `review_teams`    | list of strings | none     | 1 to 20 team slugs              | A review request to one of these teams asks for one.  |
| `review_mentions` | boolean         | `false`  | `true`, `false`                 | An `@<account> review` comment asks for a review.     |

The rules between options:

- Without `repos`, the feeder reads nothing.
- `label` works only with `feed: 'issues'`.
- `upstream` works only with `feed: 'dependabot'`.
- The four `review_` options work only with `feed: 'pulls'`, and a `pulls` mount needs at least one of them.
- A team slug is lowercase letters, digits, hyphens and underscores, up to 100 characters, as GitHub shows it.

## Environment variables

A mount signs in one of two ways: with `GITHUB_TOKEN`, or as a GitHub App with the three `GITHUB_APP_` variables. Set exactly one of the two. `edgar doctor` and `edgard` refuse a mix of both, and an App with a variable missing.

| Variable                     | Required       | What it is                                         |
| ---------------------------- | -------------- | -------------------------------------------------- |
| `GITHUB_TOKEN`               | without an App | A GitHub token, at most 500 characters. Secret.    |
| `GITHUB_APP_ID`              | as an App      | The App's id, a number shown on its settings page. |
| `GITHUB_APP_INSTALLATION_ID` | as an App      | The id of the App's installation, a number.        |
| `GITHUB_APP_PRIVATE_KEY`     | as an App      | A private key of the App, as PEM text. Secret.     |

A literal `\n` in `GITHUB_APP_PRIVATE_KEY` counts as a line break, so the key fits on one line of `.env`.

As an App, EDGAR signs a short JWT with the key and trades it for an installation token. It keeps that token, and fetches a new one when under five minutes are left. When GitHub refuses a kept token, EDGAR fetches a new one and sends the call once more. EDGAR's own account is then the App's bot user. The key and the tokens never reach an agent session.

The forge also gives Git its sign-in for private mirrors on `github.com`: the mount's token, or an installation token of its App, under the names the mount gives its variables. When several forges are mounted, Git uses the first one that offers a sign-in. Git asks for the token at each fetch, so it is always valid, and only through its credential helper. It is never written in a remote URL or a file. Without a GitHub mount, Git fetches public repositories only.

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host                              | Why                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `api.github.com`                  | Every REST call: issues, alerts, pull requests, checks and code search.         |
| `*.blob.core.windows.net`         | The end of a GitHub Actions test job's log, at the address GitHub gives for it. |
| `*.actions.githubusercontent.com` | The same logs, when GitHub serves them from its Actions hosts.                  |

Calls go over https only, and the extension never follows a redirect. For a job's log, GitHub answers with the address to download it from; the extension reads that address only on the log hosts above, with no token, and keeps only the log's last 6,000 characters.

## What it writes back

- **Comments.** Every comment EDGAR writes carries a hidden marker, so a lost answer is read back, not posted twice. Only comments by EDGAR's own account count.
- **Replies in a line comment's thread.** An answer to a question asked in a review note's thread goes into that thread, under its first comment, and carries a hidden marker too. Any other reply on an issue or a pull request opens with a "Replying to" line that links the comment it answers.
- **The "seen" reaction** on an issue it picked up.
- **Status labels.** A feeder that sets `statuses` lets team runs move their issues through the same stages as a Linear card: `working`, `review`, `waiting`, `testing` and `done`. Each name in `statuses` is a label, such as `edgar: review`. The move reads the issue first and adds the label of the new stage. It takes off the labels of the earlier stages, so an issue carries one status label at a time. The move to `done` also closes the issue as completed. It never moves an issue that is closed, or one that carries the label of a later stage. Limit: a move that hands a Linear card to a person leaves a GitHub issue's assignees as they are. See [`[[feeders]]`](../reference/configuration.md#feeders).
- **Labels.** Labels are written when a feeder names this mount as its tracker from another mount.
- **Pull requests, reviews and replies**, as [The forge](#the-forge) says. A review and a reply carry a hidden marker too.
- **Alert dismissals**, only on a `dependabot` mount with `upstream: true`.

On a mount it also feeds from, `edgard` writes only comments, its "seen" reaction, and the status labels when the feeder sets `statuses`. Set `tracker = "github"` to have the run's other comments posted on the issue too. `edgard` then logs `team trackers take comments only` and never writes the issue's other labels.

## Limits

- At most 25 repositories per mount, so the feed position, with each repository's sweep and ETag, stays within 16 KiB. Mount it again for more.
- Each call waits at most 15 seconds, and reads at most 8 MiB of answer.
- GitHub's rate limit is counted per installation or token, and every mount of one App installation shares it. When an answer shows half, a fifth, a twentieth or none of the hour's limit left, the worker logs `github quota low` once per mark in that hour, with the mount, how many calls are left, when the limit resets, and the 5 operations that worker made most on that installation's mounts in the hour, across their feeders, trackers and forges, such as `pulls.list x40`. The App's own token calls and the 304 answers GitHub does not charge are not counted. Each worker counts only its own calls, so read the lines of every worker to see the whole use. A rate-limited step waits for the reset, as [workflows](../concepts/workflows.md) says.
- A tenth of the hour's limit is kept for runs' steps. Once an answer shows no more than that left, the worker sends no feed poll and no check of a waiting run until the limit resets: each fails at once with `error_github_rate_limited`, without calling GitHub, and the feed is polled again at the reset. Steps, such as pushes, comments and the reads a step needs, may use the tenth kept. Once an answer shows nothing left, the worker sends nothing at all until the reset. A worker goes by the count left in GitHub's answers, which is the installation's, so it holds back for calls other workers made too. Search calls have their own limits and are never held for the core limit.
- A run that waits for its pull request's merge is checked once a minute, however many workers run: one worker claims it, then reads the pull request and the comments, line comments and reviews written since the wait began, about 4 requests. So 3 runs waiting cost at most about 720 requests an hour, whatever the number of workers. A worker holds the runs it claims for 15 seconds for each of the up to 50 runs a pass claims, plus 75 seconds, and starts no check that could outlive that hold, so a slow pass never shares them with another worker; a run it did not check, as on a shutdown, is due again at once, and each run is due a minute after its own check ends. A check a rate limit refused is due again at the reset, at most an hour later.
- A worker sends a read it made before as a conditional request, with the ETag of its last answer, and an answer that did not change costs a 304, which GitHub does not charge. Each mount's capability keeps at most 2 MiB of answers in each worker, none over 256 KiB, dropping the least recently used first. Workers share the checks of waiting runs, so a read is free only on a worker that read it before: with 8 workers, it saves little until each worker has read each run once, and an installation token renewed each hour may need a full read again.
- The issues feeder reads one page of 50 issues per poll.
- The alerts feeder reads every repository in turn, newest change first, one page of 50 per poll. It stops once it reaches what the last sweep saw. Each poll sends one request, so 25 repositories cost 25 requests a sweep, well inside GitHub's 5,000 an hour.
- An alert item takes no comments: a run's question on one fails with `error_github_target_invalid`. Name a different `tracker` to have run comments go elsewhere.
- For pull requests EDGAR opened, the feeder reads the reviews that ask for changes on the open pull requests of EDGAR's `edgar/` branches. It reads the 30 that changed last since its last visit: one request for the list, one per pull request and one per review that asks for changes.
- The `pulls` feeder reads the 30 pull requests changed last in each repository, one repository per poll, one request each. It reads its own account once. For each open pull request from a branch of the repository that the label or a review request hands over, it reads the head commit, one request each, to tell EDGAR's own pushes apart.
- The `pulls` feeder also reads one page of 100 of the repository's comments changed since the last visit, and stays on the repository until they are all read. It reads one page of 100 of its line comments changed since the same time. Every comment on a pull request, and every reply in a line comment's thread, goes to the review waiting on it. More than 100 thread replies between two visits wait for the next visit's overlap.
- With `review_mentions: true`, the feeder keeps the newest mention of up to 10 pull requests in each repository, so a mention that waits for a running review is not lost.
- A commit reads at most 10 pages of 100 check runs. A commit with more fails with `error_github_checks_incomplete` and never counts as passed.
- A lost comment is read back from at most 10 pages of 100 comments. More fails with `error_github_readback_incomplete`.
- A dismissal comment is cut to 280 characters.
- Reviewing an outside author's pull request is not yet built.
- Code search sends at most 10 searches a minute per mount and answers at most 10 files. A worker counts only its own searches.

## Errors

| Code                                  | When                                                            | Fix                                                                     |
| ------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `error_github_unauthenticated`        | GitHub refused the token.                                       | Make a new token. As an App, check the App id, key and installation id. |
| `error_github_app_refused`            | GitHub refused the App's signed request.                        | Check `GITHUB_APP_ID`, or generate a new key.                           |
| `error_github_app_key_invalid`        | The private key cannot sign.                                    | Set the RSA key GitHub made, as PEM text with its BEGIN and END lines.  |
| `error_github_installation_missing`   | The App is not installed where the id says.                     | Install it, and set the id of that installation.                        |
| `error_github_installation_suspended` | The installation is suspended.                                  | Unsuspend it in the account's GitHub Apps settings.                     |
| `error_github_denied`                 | The token lacks a permission for the call.                      | Give it the permission, or use another token.                           |
| `error_github_rerun_not_permitted`    | The App may not rerun that check alone.                         | Nothing: EDGAR pushes an empty commit. Grant write to rerun alone.      |
| `error_github_alerts_denied`          | Dependabot alerts are off, or the token may not read them.      | Turn them on, and give the token the read permission.                   |
| `error_github_rate_limited`           | GitHub limits the token until a time it names.                  | Wait. EDGAR retries after it.                                           |
| `error_github_not_found`              | GitHub found nothing for the call.                              | Check the repository name, and that the token can see it.               |
| `error_github_invalid`                | GitHub refused the call as invalid.                             | Check the labels and states the write names.                            |
| `error_github_note_outside_diff`      | A review note is on a line outside the diff.                    | Nothing: EDGAR posts the review again with the notes in its text.       |
| `error_github_unavailable`            | GitHub did not answer.                                          | Wait. The poll tries again.                                             |
| `error_github_redirected`             | GitHub answered with a redirect.                                | Check the repository was not renamed or moved, then fix its name.       |
| `error_github_fetch_refused`          | EDGAR refused a URL that is not a declared host.                | Report it. This is a bug in the extension.                              |
| `error_github_bad_answer`             | GitHub's answer could not be read.                              | Report it with the logged cause.                                        |
| `error_github_unexpected`             | GitHub answered with a status EDGAR does not classify.          | Report it with the logged cause.                                        |
| `error_github_target_invalid`         | A write names something that is not an issue, such as an alert. | Name another `tracker` for run comments on alerts.                      |
| `error_github_desired_invalid`        | A write holds a value GitHub cannot take.                       | Report it. The step sent a bad value.                                   |
| `error_github_alert_unknown`          | A dismissal names an alert outside this mount's repositories.   | Dismiss it on GitHub by hand, or add its repository.                    |
| `error_github_alert_changed`          | The alert changed after the person decided.                     | Read it on GitHub. Ask again, or dismiss it there.                      |
| `error_github_conflict`               | The branch or pull request changed since EDGAR read it.         | Nothing: the step reads again.                                          |
| `error_github_name_invalid`           | A step passed a name GitHub does not allow.                     | Report it. Nothing was sent.                                            |
| `error_github_checks_incomplete`      | A commit has more check runs than EDGAR reads.                  | Look at the checks on GitHub by hand.                                   |
| `error_github_readback_incomplete`    | Too many comments arrived to read a write back.                 | Check the issue by hand, and settle the write in the outbox.            |

Every code is in [Error codes](../reference/errors.md#github-extension).

## Troubleshooting

| You see                                                          | What to do                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN is not set (needed by github)` from `edgar doctor` | Set `GITHUB_TOKEN`, or the three `GITHUB_APP_` variables, in the workspace `.env`.              |
| `GITHUB_TOKEN is set but not valid` from `edgar doctor`          | Both sign-ins are set. Remove `GITHUB_TOKEN` or the `GITHUB_APP_` variables.                    |
| No work items arrive                                             | Check `repos`, `label` and the feeder's `workflow`.                                             |
| Issues from a person start read-only runs                        | Add their numeric `github_id` to their grant in `[access]`.                                     |
| A `pulls` mount offers nothing                                   | Check the pull request is handed over as set up.                                                |
| `review_requests` does nothing on an App mount                   | GitHub cannot ask an App for a review. Use `review_label`, `review_teams` or `review_mentions`. |
| `error_repository_forge_unnamed`                                 | Set `forge` on each `[[repositories]]` entry.                                                   |
| Checks rerun with an empty commit                                | The App has no write on Actions or Checks. Grant it to rerun one check alone.                   |

A worker polls only feeders whose workflow it loads, and it loads `card.to-pr` only with the session variables set.
