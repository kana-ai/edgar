# @edgar/extension-vanta

Turns failing Vanta tests into work items. It fills one slot, the **feeder**. It only reads, unless `upstream` is true.

- A test that needs attention becomes an open work item, with its failing resources and its remediation text.
- A test that passes again, or no longer applies, archives its work item.
- With `upstream: true`, a team member's word deactivates the test's failing resources in Vanta. Each item names its findings, the test with each resource's name without its tag or digest, when every failing resource was read, so the next push of a decided image is deactivated again instead of starting a run.
- With `internalPulls` as well, the pull requests a listed test fails on that were merged without an approval in an internal repository are deactivated in Vanta, and never filed.

## Token

Create an application for the Manage Vanta API in Vanta's developer console.

- Edgar asks for the `vanta-api.all:read` scope, which reads and never writes.
- With `upstream: true`, it also asks for `vanta-api.all:write`. When Vanta refuses that scope, Edgar reads alone, and each close fails with `error_vanta_write_refused` until a later token is granted it, asked for within the hour.
- Put the application's client id in `VANTA_CLIENT_ID` and its secret in `VANTA_CLIENT_SECRET`.

Edgar exchanges them for a token with the OAuth client credentials grant and keeps it in memory until a minute before it expires. Vanta keeps one live token per application, so do not share the application with another service: each new token it mints replaces Edgar's. The secret and the token never appear in errors or logs.

## Options

```ts
vanta({
  assets: { 'registry/images/payments': 'api' },
  defaultProject: 'infra',
  internalRepositories: ['acme/tools'],
});
```

- `assets`: a map from a failing resource's name (case aside) to a project name or alias, at most 200. A name is tried whole, then without an image tag or digest (`:1.2`, `@sha256:...`) or a pull request number (`#12`), then by the last path segment of that. Defaults to none.
- `defaultProject`: the project a test falls back to when no label or text routes it. Defaults to none.
- `internalRepositories`: repositories, as `owner/name`, whose resources are left out; a test that fails only on them is not raised. At most 50. Defaults to none.
- `upstream`: when true, a team member's word deactivates the failing resources of the test a run came from. Defaults to false.
- `internalPulls`: `{ tests, reason }`, at most 50 Vanta test ids and a reason of at most 300 characters. The pull requests those tests fail on that were merged without an approval in one of `internalRepositories`, and nowhere else, are deactivated in Vanta with the reason. Needs `upstream: true`, `internalRepositories`, and `GITHUB_TOKEN` or the three `GITHUB_APP_` variables. Defaults to none.

## Variables

| Variable                     | Required                           | Meaning                                                                             |
| ---------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------- |
| `VANTA_CLIENT_ID`            | yes                                | The id of the API application.                                                      |
| `VANTA_CLIENT_SECRET`        | yes                                | The secret of the API application.                                                  |
| `GITHUB_TOKEN`               | with `internalPulls`, or the App   | A GitHub token that reads every repository of the owners of `internalRepositories`. |
| `GITHUB_APP_ID`              | with `internalPulls`, or the token | A GitHub App's id.                                                                  |
| `GITHUB_APP_INSTALLATION_ID` | with the App                       | Its installation id, on all repositories of the owners.                             |
| `GITHUB_APP_PRIVATE_KEY`     | with the App                       | One of its private keys, as PEM text.                                               |

Set the token or the three App variables, not both. The App signs in with the github extension's own installation tokens.

A mount can read them under other names, as `{ environment: { VANTA_CLIENT_SECRET: 'COMPLIANCE_VANTA_SECRET' } }`.

## Hosts

It calls `api.vanta.com`, and `api.github.com` with `internalPulls`.

## Endpoints

From the Vanta developer documentation at developer.vanta.com:

- `POST /oauth/token`, a JSON body with `client_id`, `client_secret`, `scope` and `grant_type=client_credentials`.
- `GET /v1/tests?pageSize=100&pageCursor=...` ("List tests").
- `GET /v1/tests/{testId}/entities?entityStatus=FAILING&pageSize=20` ("Get test entities by test ID"), and with `pageSize=100` and `pageCursor` before a close.
- `POST /v1/tests/{testId}/entities/{entityId}/deactivate`, a JSON body with `deactivateReason` ("Deactivate test entity"), answered `202` with no body.

From the GitHub REST API documentation, with `internalPulls`:

- `GET /orgs/{org}` and `GET /search/repositories?q=user:{org} fork:true`, to check that the token sees every repository of the organization, and `GET /installation/repositories` when GitHub hides the organization's private count, as it does from an App, to check that the App is installed on all of them.
- `GET /search/issues?q="{title}" in:title is:pr is:merged user:{org}`, for a pull request Vanta names by its title.
- `GET /repos/{owner}/{name}/pulls/{number}` and `GET /repos/{owner}/{name}/pulls/{number}/reviews`.

## How it reads

- It sweeps every test, 100 a page, one page per poll, until the last page. A sweep then starts again.
- The first sweep takes every failing test as history: it is stored, and starts no run.
- Later sweeps take each test whose latest flip came after the last sweep began, less five minutes. A test that needs attention opens its item; one that is `OK`, `DEACTIVATED` or `NOT_APPLICABLE` archives it. A test `IN_PROGRESS` or `INVALID` changes nothing.
- An item's version is the test's latest flip, so a test that fails again becomes a new version of the same item.
- For each newly failing test it reads the first 20 failing resources, for at most 10 tests a poll.
- The test's name, description, failure text, remediation text and resources are vendor text. Each is fenced as untrusted data.
- Each item is labelled `svc:<project>` for every failing resource read, mapped through `assets` or else by its last path segment without a tag, digest or number, and `default:<project>` when `defaultProject` is set.
- A resource whose name is an internal repository, or starts with it and a character such as `#`, `/` or a space, is left out. A test whose resources read were all internal, with no more to read, is not raised.
- For a test listed in `internalPulls`, each failing pull request merged without an approval in an internal repository is deactivated in Vanta first. One named `owner/name#number` is read directly. One named by its title counts only when the token sees every repository of each owner, and GitHub has as many merges under that exact title in internal repositories as there are failing items under it, and none anywhere else. A merge is not remembered across sweeps, and one GitHub has not shown yet is filed.

## Limits

- Each answer is cut at 8 MiB.
- Vanta allows 50 calls a minute and sends no `Retry-After`; a rate limit backs off with the feed, and a `Retry-After`, when sent, holds every call until it passes.
- A Vanta item is written by `finding:vanta` and the feeder is machine-written, so it starts a read-only run unless its feeder entry sets `trust = "team"`.
- A close reads every failing resource of the test first, at most 10 pages of 100, and deactivates each one Vanta first saw fail before the person decided, with their words as the reason. A resource that began failing later is left as it is, and the test itself is never deactivated. More than 1000 failing resources is `error_vanta_test_too_large`, and nothing is written.
- Closing a finding in Vanta once its fix merges is not yet built.
- Vanta Gov accounts are not served; not yet built.
