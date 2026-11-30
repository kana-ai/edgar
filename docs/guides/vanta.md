# Vanta

The `vanta` extension turns failing Vanta tests into work items. It is a **feeder**. It only reads, unless you let a person's word close a finding in Vanta. A test that needs attention opens a work item with its failing resources and its remediation text; when it passes again, the work item is archived.

## The smallest example

```ts
import { vanta } from '@edgar/extension-vanta';

vanta();
```

```toml
[[feeders]]
mount = "vanta"
workflow = "card.to-pr"
```

## Options

| Option                 | Default | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assets`               | `{}`    | A map from a failing resource's name (case aside) to a project name or alias. At most 200. A name is tried whole, then without an image tag or digest (`:1.2`, `@sha256:...`) or a pull request number (`#12`), then by the last path segment of that. A resource not in the map routes by that last segment.                                                                                                          |
| `defaultProject`       | none    | The project a test falls back to when no label or text routes it, before the workspace's `default_project`. A test whose resources were not read gets only this.                                                                                                                                                                                                                                                       |
| `internalRepositories` | `[]`    | Repositories, as `owner/name`, whose resources are left out of a test, such as tooling that never reaches production. A test that fails only on them is not raised. At most 50.                                                                                                                                                                                                                                        |
| `upstream`             | `false` | When true, a team member's word deactivates a test's failing resources in Vanta. See [Close a finding on a person's word](#close-a-finding-on-a-persons-word).                                                                                                                                                                                                                                                         |
| `internalPulls`        | none    | `{ tests, reason }`: the tests, by Vanta test id (at most 50), whose pull requests merged without an approval in one of `internalRepositories` are deactivated in Vanta with `reason` (at most 300 characters), and never filed. Needs `upstream: true`, `internalRepositories`, and `GITHUB_TOKEN` or the three `GITHUB_APP_` variables. See [Deactivate internal pull requests](#deactivate-internal-pull-requests). |

```ts
vanta({
  assets: { 'registry/images/payments': 'api' },
  defaultProject: 'infra',
  internalRepositories: ['acme/tools'],
});
```

## Environment

| Variable                     | Required                           | Meaning                                                                                                                                       |
| ---------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `VANTA_CLIENT_ID`            | yes                                | The client id of a Manage Vanta API application. EDGAR asks for `vanta-api.all:read`, and also `vanta-api.all:write` when `upstream` is true. |
| `VANTA_CLIENT_SECRET`        | yes                                | The secret of that application. Do not share the application with another service.                                                            |
| `GITHUB_TOKEN`               | with `internalPulls`, or the App   | A GitHub token that reads every repository of the owners of `internalRepositories`, their pull requests and reviews, and their organization.  |
| `GITHUB_APP_ID`              | with `internalPulls`, or the token | The id of a GitHub App, to sign in as its installation instead of with a token.                                                               |
| `GITHUB_APP_INSTALLATION_ID` | with the App                       | The id of the App's installation on the owners' organization. Install it on all repositories, with read access to pull requests.              |
| `GITHUB_APP_PRIVATE_KEY`     | with the App                       | One of the App's private keys, as PEM text. A literal `\n` stands for a line break.                                                           |

Set `GITHUB_TOKEN` or the three `GITHUB_APP_` variables, never both; a mount that sets both, or only part of the App, does not load. A GitHub App signs in the same way as on a [github mount](github.md): EDGAR asks for an installation token and renews it before it expires. A mount can read each variable under another name through its environment map. The extension may reach only `api.vanta.com`, and `api.github.com` with `internalPulls`.

## What it does

It sweeps every test, page by page. The first sweep stores the tests that fail today as history and starts no run. Later sweeps raise each test that flipped. Vanta's text is fenced as untrusted data. Each test is labelled `svc:<project>` for every failing resource read, and `default:<project>` when `defaultProject` is set, so several projects can share one mount through [`[routing]`](../reference/configuration.md#routing).

A test is written by `finding:vanta`, not a person, so by default it starts a read-only run. Set `trust = "team"` on the feeder to let its tests start team runs that may open a pull request. The finding text stays fenced as untrusted data inside the prompt, so it never becomes an instruction; `trust` decides only whether the run may push a branch and open a draft pull request, and a person still merges.

Closing a finding in Vanta once its fix merges is not yet built. Limits and endpoints are in the package's [README](../../extensions/vanta/README.md).

## Close a finding on a person's word

Sometimes the team decides a failing test needs no change: the risk is accepted, or the resource is out of scope. Set `upstream: true` to let EDGAR deactivate the test's failing resources in Vanta when a team member says so:

```ts
vanta({ upstream: true });
```

- A team member asks in Chat, about the test's run, for example: "These repositories are archived and read only. We accept this, deactivate it in Vanta." It works as for [Dependabot alerts](github.md#close-an-alert-on-a-persons-word): only a team member's own words close a finding, and only the test the run came from.
- EDGAR reads every resource failing that test, then deactivates each one that Vanta first saw fail before the person decided, with their words as the reason. A resource that began failing after that was not part of the decision and is left as it is. The test itself is never deactivated. A test failing on more than 1000 resources is left as it is, with `error_vanta_test_too_large`.
- Vanta may show the change only after the test runs again.
- The application must be allowed the `vanta-api.all:write` scope. With `upstream: true`, EDGAR asks for it with each token; when Vanta refuses it, EDGAR keeps reading with `vanta-api.all:read` alone, and the close fails with `error_vanta_write_refused`. EDGAR asks for write again with its next token, within the hour.
- The close is owed through the outbox, so it is retried after an outage. When it fails for good, the resources stay failing and the run's page shows why.
- Once a close is delivered, EDGAR keeps the decision for this mount, by what the finding is: the test and each failing resource's name without its tag or digest, so the next push of an image is deactivated again. A test whose failing resources were not all read in that poll names no findings, and starts a run. When a later sweep opens a newer record whose findings all have a kept decision, EDGAR owes the same close again, with the same words and reason, instead of starting a run. The poll's log lists such items as `renewed`. A record with any finding nobody decided starts a run as before.

## Deactivate internal pull requests

Some repositories never reach production, and their pull requests are merged without a second review by design, such as tooling. A test that checks reviews fails on those merges. List the repositories in `internalRepositories`, and the tests and a short reason in `internalPulls`:

```ts
vanta({
  upstream: true,
  internalRepositories: ['acme/tools'],
  internalPulls: {
    tests: ['github-pr-approvals'],
    reason: 'Internal tooling that never reaches production, merged without review by design.',
  },
});
```

- When a listed test starts failing, EDGAR reads the pull requests it fails on and asks GitHub about each. One that was merged without an approval in one of `internalRepositories` is deactivated in Vanta with `reason`, and left out of the test. No run starts and nobody is asked. A test left with nothing else failing is not raised. A test with other failing resources is raised with only those.
- Vanta's API reference does not say how it names a pull request. Vanta has named one by its title, and by `owner/name#number`. A pull request named `owner/name#number` is read directly.
- A pull request named by its title counts only when GitHub has it merged under that exact title in one of `internalRepositories`, and in nothing else the owners of those repositories hold. That is only certain when the token sees every repository of each owner. EDGAR checks it: each owner must be an organization, and the repositories the token can find must match the organization's own count of public and private repositories. Otherwise no title counts, and the test is filed as before. Give a title as many merges as items: two failing items under one title need two such merges.
- A failing pull request that GitHub has not shown yet, or that was approved, or that was also merged under its title somewhere else, stays in the test.
- When GitHub cannot answer for now, the poll asks again later. When it refuses for good, such as for an expired token, `edgard` logs a warning, and the test is filed as before. When Vanta refuses the deactivation for good, such as with `error_vanta_write_refused`, the pull request stays in the test.
- An App's installation must see every repository of each owner, as a token must. GitHub does not show an installation the organization's private repository count, so for an App EDGAR asks the installation itself: an installation on all of the organization's repositories sees them all, and one on chosen repositories does not, even when it was given every one, so no title counts and the test is filed as before. A pull request named `owner/name#number` does not need either check.
- When GitHub refuses the App's sign-in, the poll logs `error_github_app_refused`, and the test is filed as before.
- Without `GITHUB_TOKEN` or the App's variables, `edgard` logs a warning at start, and these pull requests are filed as before.

## When something fails

| You see                       | What to do                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `error_vanta_unauthenticated` | The secret was rotated, or another service minted a token for the same application.                                      |
| `error_vanta_denied`          | Use an application that may request `vanta-api.all:read`.                                                                |
| `error_vanta_rate_limited`    | Vanta allows 50 calls a minute. Poll less often.                                                                         |
| `error_vanta_write_refused`   | Let the application request `vanta-api.all:write`, or set `upstream` to false.                                           |
| `error_vanta_github_denied`   | Give `GITHUB_TOKEN`, or the App's installation, read access to every repository of the owners of `internalRepositories`. |

Every code is in [Error codes](../reference/errors.md#vanta-extension).
