# GitHub

Connects EDGAR to GitHub with a token, or as a GitHub App.

## What it gives

- **Feeder:** reads the issues of up to 25 repositories as work items, one request per poll, visiting the repositories in turn. It drops pull requests. With `feed: 'dependabot'` it reads their Dependabot alerts instead: one machine-written work item per alert, labelled `svc:<repository name>` so a shared mount routes it, and closed once the alert is dismissed or fixed. With `upstream: true` as well, it can dismiss one of those alerts when a team member asks EDGAR to, and a newer alert for the same repository, advisory and manifest is dismissed again instead of starting a run.
- **Tracker:** writes comments, labels, status and the "seen" reaction back to an issue. A feeder's `statuses` names a label for each stage: the issue carries the label of its stage alone, and closes on `done`; a closed issue never moves. Each comment carries a hidden marker, so a lost answer is read back, not posted twice.
- **Forge:** makes branches, commits and draft pull requests, adds the repository's `labels` to them, reads and reruns check runs, and marks a pull request ready. It posts a review with a note on each line range and one-click suggestions, and replies inside a note's thread; it never approves. It tells which commit a merged pull request merged as, and whether one commit holds another, by GitHub's compare. It never merges.

## Options

| Option     | Default  | What it is                                                                                                      |
| ---------- | -------- | --------------------------------------------------------------------------------------------------------------- |
| `repos`    | none     | 1 to 25 repositories as `owner/name`, such as `octocat/hello-world`. Without it, the feeder reads nothing.      |
| `label`    | none     | Only issues with this label become work items. 1 to 50 characters.                                              |
| `feed`     | `issues` | `issues`, or `dependabot` to read Dependabot alerts. A `dependabot` mount takes no `label`.                     |
| `upstream` | `false`  | On a `dependabot` mount, lets EDGAR dismiss an alert when a team member asks it to. Any other mount refuses it. |

## Variables

| Variable                     | Secret | Required       | What it is                                                                                                                                                                                                                                               |
| ---------------------------- | ------ | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`               | yes    | without an App | A GitHub token, at most 500 characters. It must read issues, write comments and labels, push branches and open pull requests on the listed repositories. A `dependabot` mount's token must read Dependabot alerts, and write them with `upstream: true`. |
| `GITHUB_APP_ID`              | no     | as an App      | The GitHub App's id.                                                                                                                                                                                                                                     |
| `GITHUB_APP_INSTALLATION_ID` | no     | as an App      | The id of the App's installation on the account that owns the repositories.                                                                                                                                                                              |
| `GITHUB_APP_PRIVATE_KEY`     | yes    | as an App      | A private key of the App, as PEM text; a literal `\n` counts as a line break.                                                                                                                                                                            |

Set `GITHUB_TOKEN`, or all three `GITHUB_APP_` variables, never both. As an App, the extension signs a JWT with the key, trades it for an installation token, keeps that token until under five minutes are left, and fetches a new one once when GitHub refuses it. Edgar's own account is then the App's bot user. The App's permissions are in the [GitHub guide](../../docs/guides/github.md#sign-in-as-a-github-app).

## Hosts

`api.github.com` only, over https, with no redirects. `edgard` also hands `GITHUB_TOKEN`, or an installation token of the App asked for at each fetch, to Git, through its credential helper only, for private mirrors on `github.com`.

## Mount it

```ts
import { defineConfig } from '@edgar/core';
import { github } from '@edgar/extension-github';

export default defineConfig({
  extensions: [github({ repos: ['acme/api'], label: 'edgar' })],
});
```

A second mount with its own token reads the variable under another name:

```ts
github({ repos: ['acme/oss'] }, { id: 'oss', environment: { GITHUB_TOKEN: 'OSS_GITHUB_TOKEN' } });
```

## Limits

- At most 25 repositories per mount, so the position, with each repository's sweep and ETag, stays within 16 KiB. Mount it again for more.
- On a mount it also feeds from, `edgard` writes only comments and its "seen" reaction, and the status labels when the feeder sets `statuses`, never other labels. A feeder that names the same mount as its `tracker` gets the run's comments, and `edgard` logs `team trackers take comments only`.
- A Dependabot alert's author is `dependabot:<owner/name>`; it starts a team run only on a feeder with `trust = "team"`. A run's question on an alert item fails with `error_github_target_invalid`, since an alert is not an issue.
- With `upstream: true`, the feeder dismisses only the alert a run came from, after reading it: an alert that is no longer open is left as it is, and one that changed after the person decided, such as one reopened since, is left open with `error_github_alert_changed`. The person's words become the dismissal comment, cut to the 280 characters GitHub takes. Dismissing a newer alert of the same finding on a later sweep is not yet built.
- An issue author is known by numeric GitHub id. Add `github_id` to their grant in `[access]`, or their issues start read-only runs.
- An issue a person opened is their request: the ready notice and the issue comment name them, by the name GitHub shows, or else their login. An issue a bot opened names nobody.
- The feeder reads the reviews asking for changes on the open pull requests of EDGAR's `edgar/` branches, the newest 30 that changed since its last visit, as comments on those pull requests.

More: [GitHub guide](../../docs/guides/github.md) and the `error_github_*` codes in [Error codes](../../docs/reference/errors.md#github-extension).
