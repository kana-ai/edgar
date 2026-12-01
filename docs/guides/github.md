# GitHub

The `github` extension connects EDGAR to GitHub with a token, or as a GitHub App. It gives three capabilities:

- a **feeder** that reads the issues of up to 25 repositories, as work items;
- a **tracker** that writes comments, labels, status and the "seen" reaction back to an issue;
- a **forge** that makes branches, commits and draft pull requests, labels them, reads check runs, reruns them and marks a pull request ready. A GitHub Actions check is rerun through its job, since GitHub lets an app rerequest only its own check runs. An App whose installation has no write on Actions, or on Checks for another app's check, is never asked: EDGAR reads the installation's grants from its token, and pushes one empty commit, "Run the checks again", on the run's own branch, which runs every check of the pull request again. The commit carries an `Edgar-Call` trailer, so a retry after a lost answer finds it and pushes no second one. A squash merge drops it. When GitHub refuses that commit too, the check counts as having spent its reruns. A check that still fails after its reruns goes to the `fixer` agent by name. Each rerun writes a `github rerun` line to edgard's log: the repository, the check, the path it took (`actions.rerun_job`, `checks.rerequest`, or `refused` when the grants allow neither), the installation's grants on Actions and Checks (`token` for a token), and the failure's code. It posts a review on a pull request, which comments or asks for changes and never approves, with a note on each line range it has a finding on and, where it has replacement code, a one-click suggestion; and it replies inside a note's thread, with a new one-click suggestion when it has one. A review and a reply carry a hidden marker, so a lost answer is read back, not posted twice. When GitHub refuses a note on a line outside the pull request's diff, such as on a renamed or binary file, EDGAR posts the review again under the same marker with no notes, each note's text and suggestion added to the review's text. It also says which commit a merged pull request merged as, whether an open pull request conflicts with its base, and whether one commit holds another. A merge commit, which brings the base branch into a pull request that conflicts with it, is made through the Git Data API with both parents and moves the branch without force.

## The smallest example

`edgar.config.ts`:

```ts
import { defineConfig } from '@edgar/core';
import { github } from '@edgar/extension-github';

export default defineConfig({
  extensions: [github({ repos: ['acme/api'], label: 'edgar' })],
});
```

`.env`:

```text
GITHUB_TOKEN=<your token>
```

`projects/api/edgar.toml`:

```toml
[[feeders]]
mount = "github"
workflow = "card.to-pr"
```

## Options

| Option            | Default  | Meaning                                                                                                                                                                                               |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repos`           | none     | 1 to 25 repositories as `owner/name`, such as `octocat/hello-world`. The feeder reads issues from these. Without it, the feeder reads nothing.                                                        |
| `label`           | none     | Only issues with this label become work items. 1 to 50 characters.                                                                                                                                    |
| `feed`            | `issues` | What the mount's feeder reads: `issues`, `dependabot` for the repositories' Dependabot alerts, or `pulls` for pull requests to review. A `dependabot` mount takes no `label`.                         |
| `review_label`    | none     | On a `pulls` mount, a pull request with this label asks for a review. 1 to 50 characters.                                                                                                             |
| `review_requests` | `false`  | On a `pulls` mount, a pull request that asks EDGAR's own account for a review asks for one. A `pulls` mount needs `review_label`, `review_requests = true` or both, and any other mount refuses both. |
| `upstream`        | `false`  | On a `dependabot` mount, lets EDGAR dismiss an alert when a team member asks it to. See [Close an alert on a person's word](#close-an-alert-on-a-persons-word). Any other mount refuses it.           |

## Environment

A mount signs in one of two ways: with `GITHUB_TOKEN`, or as a GitHub App with the three `GITHUB_APP_` variables. Set exactly one of the two. `edgar doctor` and `edgard` refuse a mix of both, and an App set with a variable missing.

| Variable                     | Required       | Meaning                                                                                                                      |
| ---------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`               | without an App | A GitHub token, at most 500 characters. Secret.                                                                              |
| `GITHUB_APP_ID`              | as an App      | The App's id, a number shown on its settings page.                                                                           |
| `GITHUB_APP_INSTALLATION_ID` | as an App      | The id of the App's installation on the account that owns the repositories, a number.                                        |
| `GITHUB_APP_PRIVATE_KEY`     | as an App      | A private key of the App, as PEM text. Secret. A literal `\n` counts as a line break, so the key fits on one line of `.env`. |

The token, or the App, needs to read issues, write comments and labels, push branches and open pull requests on the repositories you list. `edgard` also gives the token, or an installation token of the App, to Git, through its credential helper only, for private mirrors on `github.com`. Git gets a token that is valid at each fetch; it is never written in a remote URL or a file.

The extension may reach only `api.github.com`.

## Sign in as a GitHub App

An App acts as its own bot account, so EDGAR's comments and pull requests do not come from a person, and its tokens last one hour.

1. Create an App under your account or organization settings, in Developer settings, GitHub Apps, or reuse one you have. It needs no webhook and no callback URL.
2. Give it these repository permissions:

   | Permission        | Access         | Used for                                                                           |
   | ----------------- | -------------- | ---------------------------------------------------------------------------------- |
   | Contents          | Read and write | Branches, commits, and Git fetches of private repositories.                        |
   | Pull requests     | Read and write | Draft pull requests and marking them ready.                                        |
   | Issues            | Read and write | The feeder, comments, labels on issues and pull requests, and the "seen" reaction. |
   | Checks            | Read           | Reading check runs. Write lets EDGAR rerun another app's check alone.              |
   | Actions           | Read           | Write lets EDGAR rerun one failed Actions job alone, instead of an empty commit.   |
   | Commit statuses   | Read           | Reading the status of a commit.                                                    |
   | Metadata          | Read           | Required by GitHub for every App.                                                  |
   | Dependabot alerts | Read           | Only for a mount with `feed = "dependabot"`.                                       |

3. Generate a private key on the App's page. GitHub downloads it as a `.pem` file.
4. Install the App on the account that owns the repositories, for all of them or only the ones you list. The installation id is the number at the end of the installation's settings URL.
5. Set the variables in the workspace `.env`, and leave `GITHUB_TOKEN` unset:

   ```text
   GITHUB_APP_ID=123456
   GITHUB_APP_INSTALLATION_ID=7890123
   GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----\n"
   ```

EDGAR signs a short JWT with the key, trades it for an installation token, keeps that token, and fetches a new one when under five minutes are left. When GitHub refuses a kept token, EDGAR fetches a new one and sends the call once more. The key and the tokens never reach an agent session.

## What it does

- A run's question is posted as a comment on its issue, with its answers in words. A team member answers it by replying on the issue with one of the answers as the first line and any instruction on the lines after it, or in the web app; the first answer wins. A reply with only an instruction means one more round where the question offers one, and leaves any other question open.
- On a mount it also feeds from, `edgard` writes only comments and its "seen" reaction, and the status labels below when the feeder sets `statuses`. Set `tracker = "github"` to have the run's other comments posted on the issue too; `edgard` then logs `team trackers take comments only` and never writes the issue's labels. Labels are written when a feeder names the tracker from another mount.
- A feeder that sets `statuses` lets team runs move their issues through the same stages as a Linear card: `working`, `review`, `waiting`, `testing` and `done`. Each name in `statuses` is a label, such as `edgar: review`. The move reads the issue first, adds the label of the new stage, which GitHub creates when the repository does not have it yet, and takes off the labels of the earlier stages, so an issue carries one status label at a time. The move to `done` also closes the issue as completed. It never moves an issue that is closed, or one that carries the label of a later stage. The token, or the App's Issues permission, must write issues. See [`[[feeders]]`](../reference/configuration.md#feeders).
- The feeder visits the repositories in turn, one page per poll. It drops pull requests: only issues become work items.
- A label `priority:urgent`, `priority:high` or `priority:low` sets an issue's priority; an issue with none is normal. See [which run is claimed first](../concepts/work-items-and-runs.md#which-run-is-claimed-first).
- A team member's review that asks for changes on a pull request EDGAR opened works as their comment on it would: while the run waits for the merge, it starts a revise run with the review's text and each of its line comments, with the file and line it is on. The feeder reads the reviews of the open pull requests on EDGAR's `edgar/` branches that changed since its last visit, one request for the list, one per pull request and one per review that asks for changes. An approval or a plain comment review starts nothing.
- An item's author id is the numeric GitHub user id. Add `github_id` to a grant in `[access]` so EDGAR knows the author. See [Configuration](../reference/configuration.md#access).
- When a person opened the issue, the ready notice and the comment EDGAR leaves on the issue say the pull request was opened on their behalf, by the name GitHub shows for them, or else their login. An issue a bot opened names nobody.
- Every comment EDGAR writes carries a hidden marker, so a lost answer is read back, not posted twice. Only comments by EDGAR's own account count.
- The forge adds the `labels` of a project's `[[repositories]]` entry to each draft pull request it opens or finds again after a crash. GitHub creates a label the repository does not have yet, so the token, or the App's Issues permission, must write issues. A refused label fails the step, which is tried again; adding a label twice changes nothing. See [Configuration](../reference/configuration.md#repositories).
- The forge never follows a redirect.

## Dependabot alerts as work items

Mount the extension a second time with `feed = "dependabot"`, and point a feeder at that mount:

```ts
github({ repos: ['acme/api'] }),
github({ repos: ['acme/api'], feed: 'dependabot' }, { id: 'github-alerts' }),
```

```toml
[[feeders]]
mount = "github-alerts"
name = "dependabot"
workflow = "card.to-pr"
```

- Each alert is one work item: the advisory summary and the package as title; the severity, manifest path, vulnerable versions, first patched version, advisory ids and a link to the alert in the body; the advisory's description fenced as untrusted data.
- A dismissed or fixed alert closes its item. Only alerts that change after the feeder starts start runs.
- The feeder reads every repository in turn, newest change first, one page of 50 per poll, and stops once it reaches what the last sweep saw. Each poll sends one request, so 25 repositories cost 25 requests a sweep, well inside GitHub's 5,000 an hour.
- Each alert carries the label `svc:<repository name>`. When several projects read the mount, the alert goes to the project with that name or alias; see [`[routing]`](../reference/configuration.md#routing).
- An alert's author is `dependabot:<owner/name>`. No person wrote it, so by default it starts a read-only run. Set `trust = "team"` on the feeder to let alerts start team runs that may open a pull request. A person still merges.
- Every alert is a dependency to move. With `batch` on a team feeder, the alerts of one sweep for a project share one run and one pull request; see `batch` in the [configuration reference](../reference/configuration.md#feeders).
- The token must read Dependabot alerts: on a fine-grained token, the "Dependabot alerts" read permission; on a classic token, the `security_events` scope (`public_repo` is enough for a public repository). Dependabot alerts must be on in the repository's Code security settings. Otherwise each poll fails with `error_github_alerts_denied`.
- An alert item takes no comments: a run's question on one fails with `error_github_target_invalid`. Name a different `tracker` to have run comments go elsewhere.

## Review people's pull requests

Mount the extension again with `feed = "pulls"`, and point a feeder that runs `pr.review` at that mount:

```ts
github({ repos: ['acme/api'], feed: 'pulls', review_label: 'edgar-review' }, { id: 'github-reviews' }),
```

```toml
[[feeders]]
mount = "github-reviews"
workflow = "pr.review"
tracker = "github-reviews"
```

- A person hands a pull request to EDGAR in any of the ways the mount turns on, and each pull request is one work item:
  - `review_label`: the pull request carries this label.
  - `review_requests = true`: the pull request asks EDGAR's own account for a review. This works with a token; GitHub does not let a pull request ask a GitHub App for a review.
  - `review_teams`: the pull request asks one of these teams for a review, named by their slug, such as `["platform-reviewers"]`.
  - `review_mentions = true`: a person comments on the pull request with `@<account> review` as the first line that is neither blank nor quoted, in any case. `<account>` is EDGAR's own login, without `[bot]` for a GitHub App, such as `@acme-edgar review`. A comment by a bot or by EDGAR's own account, and a mention on an issue that is not a pull request, start nothing. This is how people reach a GitHub App, which cannot be asked for a review or assigned.
- An open draft is not offered; mark it ready for review first.
- Each review answers one request. While the label or a review request hands the pull request over, the request is its head commit, so a new push starts a new review once the last one has ended. A new mention is a new request too. The same request starts nothing again, and EDGAR's own fixes pushed to the pull request start no second review. A request that comes while a review of the same pull request is still going waits, and starts once that review has ended; a review that waits for its author's answer ends instead, and the new request starts at once.
- The item's version is the time the pull request last changed, and a merged or closed pull request closes it.
- This second mount is a forge too, so the workspace now mounts two forges: set `forge = "github"` on each `[[repositories]]` entry, or `forge` on each project of a preset, so EDGAR knows which mount pushes each repository. Until then `edgard` and `edgar doctor` refuse the workspace with `error_repository_forge_unnamed`.
- Only pull requests from a branch of the repository itself are offered. A pull request from a fork is never offered.
- The feeder reads the 30 pull requests changed last in each repository, one repository per poll, one request each. It reads its own account once. For each open pull request the label or a review request hands over, it reads the head commit, one request each, to tell EDGAR's own pushes apart. It also reads one page of 100 of the repository's comments changed since the last visit, and stays on the repository until they are all read, and one page of 100 of its line comments changed since the same time. Every comment on a pull request, and every reply in a line comment's thread, goes to the review waiting on it, which is how EDGAR reads the answers below. More than 100 thread replies between two visits wait for the next visit's overlap. With `review_mentions = true`, it keeps the newest mention of up to 10 pull requests in each repository, so a mention that waits for a running review is not lost.
- A team member's pull request is reviewed, even when its checks fail. An outside author's pull request is not reviewed yet. See [the pr.review workflow](../concepts/workflows.md#the-prreview-workflow).
- EDGAR posts what it found as one review on the pull request. Every finding, the checks that did not pass, and those still running when EDGAR reviewed, are listed in the review's text, each in its own sentence. A finding on lines of the change is also a note on those lines, with a one-click suggestion whenever the fix fits in those lines. A fix that needs another file or other lines is described in the note instead. Findings are numbered F1, F2 and on. The review asks for changes when a finding is a blocker, and only comments otherwise. EDGAR never approves or merges a pull request.
- Then EDGAR asks, in a comment, which findings to apply. Reply with one of these on the first line: `Apply all`, `Apply` and the finding ids, such as `Apply F1 F3`, or `Skip`. The web app and chat show `Apply all` and `Skip` as buttons; to apply only some findings, write `Apply` and their ids. A mention or marks around it change nothing: `@edgar Apply: F1.` reads as `Apply F1`. Only the pull request's author can approve: an answer from anyone else, or from the web app, is refused, and the question is asked again. An answer the author writes while EDGAR is busy answering someone counts when EDGAR is done. The "Commit suggestion" button on a note works too.
- A reply under the note of one finding is about that finding alone. A reply whose first line reads `Apply`, with any mention, case or marks around it, applies that finding, and the lines after it are the author's words for the fix. Only the author can approve this way too. When such a reply wakes the review, EDGAR also reads the author's other replies since it last read the pull request, and applies every finding applied under its note, together with any `Apply` in the conversation. A reply under a note written after that read waits for the next question. Any other reply under a finding's note is a question about it, as below, and EDGAR reads it as `About F2:` and the reply. A reply under a note that is not one of this review's findings is read as an ordinary reply.
- Any other reply, from anyone on the team, is a question for EDGAR: it answers on the pull request, posts a changed suggestion in the note's thread, or in its answer as code for a finding with no note, and asks again. After 10 exchanges it stops.
- EDGAR applies only the chosen findings, runs the project's checks, and pushes one commit to the pull request's own branch. It pushes nothing when a check the change made fails, or when the branch moved since the review or during the fix; then it says so and asks for a new review. It replies "Applied in" and the commit in each applied note's thread, and sums up what stays open.
- `tracker` set to the same mount posts the run's questions on the pull request too. The review's own comments, and why a review stopped, always go to the pull request.
- A card can ask for a review too. When a card assigned to EDGAR asks only for a review of one open pull request in a repository of the workspace, `card.to-pr` adds the `edgar-review` label to that pull request and posts one comment there saying a card asked for a review. It tells the card that the review and its questions are on the pull request, and ends without changing code. That comment is a new request, so the review runs again even on a commit EDGAR already reviewed, with or without `review_mentions`. The review then runs as if a person had asked, so only the pull request's author approves its changes. Set `review_label = "edgar-review"` on the reviews mount for this; a mount that names another label never sees the request. A pull request outside the workspace's repositories, one that is closed, a card that links no pull request, or a forge that cannot be asked for a review goes to a person with the reason.

### Close an alert on a person's word

Sometimes the team decides an alert needs no change: the risk is accepted, the advisory is wrong, or the code does not use the package. Set `upstream: true` on the alerts mount to let EDGAR close the alert on GitHub when a team member says so:

```ts
github({ repos: ['acme/api'], feed: 'dependabot', upstream: true }, { id: 'github-alerts' }),
```

- A team member asks in Chat, about the alert's run, for example: "We accept this risk: the parser only reads our own files. Close it in Dependabot." The answerer reads the request in their words; nothing looks for a fixed phrase. An outside author's words never close an alert. EDGAR closes the alert only when the reason it was given appears in that message itself, spacing and case aside, so words that come from the alert or the card can never close it.
- EDGAR dismisses exactly the alert the run came from, never one the message names. The person's words become the dismissal comment, cut to the 280 characters GitHub takes. The reason is `tolerable_risk`, or `inaccurate` or `not_used` when the person says the advisory is wrong or the package is not used.
- The dismissal is owed through the outbox in the same transaction as the answer, so it is retried after an outage and never lost. Before it dismisses, EDGAR reads the alert: one that is no longer open is left as it is, and one that changed after the person decided, such as one reopened since, is left open with `error_github_alert_changed`.
- When the dismissal fails for good, the alert stays open, and the run's page shows why. An item from a mount without `upstream: true` is not closed, and the answer says so.
- The token must also write Dependabot alerts: on a fine-grained token, the "Dependabot alerts" read and write permission; on a classic token, the `security_events` scope. A refusal is `error_github_denied`.
- Once a close is delivered, EDGAR keeps the decision for this mount, by what the finding is: the alert's repository, advisory id and manifest, so a new alert for the same advisory in the same manifest is dismissed again. When a later sweep opens a newer record whose findings all have a kept decision, EDGAR owes the same close again, with the same words and reason, instead of starting a run. The poll's log lists such items as `renewed`. A record with any finding nobody decided starts a run as before.
- The [Aikido](aikido.md#close-a-finding-on-a-persons-word) and [Vanta](vanta.md#close-a-finding-on-a-persons-word) extensions close a finding the same way.

## Mount it twice

To read two sets of repositories with two tokens:

```ts
github({ repos: ['acme/api'] }),
github({ repos: ['acme/oss'] }, { id: 'oss', environment: { GITHUB_TOKEN: 'OSS_GITHUB_TOKEN' } }),
```

A feeder then names `mount = "oss"`.

## When something fails

| You see                                                          | What to do                                                                                                                                                                       |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN is not set (needed by github)` from `edgar doctor` | Set `GITHUB_TOKEN`, or the three `GITHUB_APP_` variables, in the workspace `.env`.                                                                                               |
| `GITHUB_TOKEN is set but not valid` from `edgar doctor`          | Both sign-ins are set. Remove `GITHUB_TOKEN` or the `GITHUB_APP_` variables.                                                                                                     |
| `error_github_unauthenticated`                                   | The token is wrong or expired. Make a new one. On a GitHub App mount, check the App id, its private key and the installation id.                                                 |
| `error_github_app_refused`                                       | GitHub refused the App's signed request: the App id is wrong, or the key was revoked. Check `GITHUB_APP_ID`, or generate a new key.                                              |
| `error_github_installation_missing`                              | The App is not installed where `GITHUB_APP_INSTALLATION_ID` says. Install it, and set the id of that installation.                                                               |
| `error_github_installation_suspended`                            | The installation is suspended. Unsuspend it in the account's GitHub Apps settings.                                                                                               |
| `error_github_denied`                                            | The token lacks a permission for that call. Give it the permission, or use another token.                                                                                        |
| `error_github_rerun_not_permitted`                               | The App may not rerun that check alone. Nothing to do: EDGAR runs the checks again with an empty commit. To rerun one check alone, grant the App write on Actions, or on Checks. |
| `error_github_alerts_denied`                                     | Dependabot alerts are off, or the token may not read them. Turn them on, and give the token the Dependabot alerts read permission.                                               |
| `error_github_rate_limited`                                      | GitHub limits the token until the time it names. EDGAR retries after it.                                                                                                         |
| `error_github_alert_changed`                                     | The alert changed after the person decided, so EDGAR left it open. Read it on GitHub, and ask again or dismiss it there.                                                         |
| `error_github_conflict`                                          | The branch or pull request changed since EDGAR read it. The step reads again.                                                                                                    |
| No work items arrive                                             | Check `repos`, `label` and the feeder's `workflow`. A worker polls only feeders whose workflow it loads, and it loads `card.to-pr` only with the session variables set.          |

Every code is in [Error codes](../reference/errors.md#github-extension).

## Next

- [Linear](linear.md), for cards in Linear.
- [Configuration](../reference/configuration.md), for `[[feeders]]` and `[access]`.
