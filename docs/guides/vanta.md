# Vanta

The `vanta` extension turns failing Vanta tests into work items, and fills one slot: a feeder.

## What it does

- A test that needs attention opens a work item, with its failing resources and its remediation text.
- A test that passes again, or no longer applies, archives its work item.
- It only reads, unless you let a person's word close a finding in Vanta. See [Close a finding on a person's word](#close-a-finding-on-a-persons-word).

### How it reads

- It sweeps every test, 100 a page, one page per poll, until the last page. A sweep then starts again.
- The first sweep takes every failing test as history: it is stored, and starts no run.
- Later sweeps take each test whose latest flip came after the last sweep began, less five minutes. A test that needs attention opens its item. One that is `OK`, `DEACTIVATED` or `NOT_APPLICABLE` archives it. A test `IN_PROGRESS` or `INVALID` changes nothing.
- A test that keeps failing is read again, at most 10 tests a poll, the one read longest ago first. When other resources fail it than before, only the project's item that changed opens again. A project with no failing resource left has its item archived. A resource keeps its name across image tags and digests, so a new push alone raises nothing.
- An item's version is the test's latest flip, or the time of the poll that saw its resources change.
- For each newly failing test it reads the first 100 failing resources, or 20 for a test in `internalPulls`, for at most 10 tests a poll.
- When a newly failing test has resources, it also reads Vanta's lists of vulnerabilities and of the assets they are in, once a poll. A resource that is a vulnerability then carries its asset, such as an image or a repository, and the version that fixes it when Vanta names one.
- The test's name, description, failure text, remediation text and resources are vendor text. Each is fenced as untrusted data.
- A failing resource that is a website, which Vanta lists as `URL`, is checked live when its item opens and the website is in `websites`, so triage and the planner see what the site does today, not only what Vanta says. The card then has a section `Live check of <host>:`, fenced as data, after the failing resources. See [Live check of a website](#live-check-of-a-website).
- A resource whose name, or whose asset's name, is an internal repository, or starts with it and a character such as `#`, `/` or a space, is left out. A test whose resources read were all internal, with no more to read, is not raised.

### Live check of a website

Vanta's TLS tests, such as an expired certificate, weak ciphers or no https redirect, name the website they test. What Vanta reports can be stale, or be about another address than the site people use. So when the item of such a test opens, EDGAR checks the site once, read-only, from the server, when you list it in `websites`:

- **https:** a TLS handshake on port 443. It verifies the certificate, as a browser does, and reports the protocol and the day the certificate expires, or the code of the certificate failure, such as `CERT_HAS_EXPIRED`. Then `HEAD /` on the same connection, and the host it redirects to, since a redirect to another domain matters.
- **TLS 1.0 and 1.1:** a handshake that offers only those. It reports `accepted`, `refused by the site` when the site ends the handshake (an alert or a reset), or `not tested` when the failure is on EDGAR's side.
- **http:** `HEAD /` on port 80, with its status and `Location`.

Each step that fails is a line of the text, such as `could not connect: ECONNREFUSED`, never a failed poll. The text has no timings, so it changes only when the site does.

The check only reaches the websites a person lists in the mount's `websites` option, each a plain host name, and the same name with `www.` in front. With `websites` empty, the default, nothing is checked and no connection is opened. A failing website that is not listed gets the line `Not checked: <host> is not in this mount's websites.`, so triage knows nothing was checked.

The check only reaches a plain public DNS name: no IP address, port, path or `localhost`. EDGAR resolves the name once and refuses it when any address is private, loopback or link-local. It then connects to the address it resolved, so a second DNS answer cannot move the check. Only IPv4 addresses are checked.

### Routing to projects

A failing test's remediation deadline sets how soon its card wants work: `OVERDUE` is urgent, `DUE_SOON` is high, and any other status leaves it normal.

A test that fails on vulnerabilities becomes one item per project its assets are in, with the id `<test>:<project>` and the label `svc:<project>`. Each holds that project's resources only. The resources with no known asset go once into one more item, with the id `<test>`, which routes by their names, so no advisory is worked by two projects. A project comes from the asset's name through `assets`, or else from its last path segment without a tag or digest. An item is archived when the test no longer fails in its project.

Any other test stays one item, labelled `svc:<project>` for every failing resource read, mapped through `assets` or else by its last path segment without a tag, digest or number. It is also labelled `default:<project>` when `defaultProject` is set. So several projects can share one mount through [`[routing]`](../reference/configuration.md#routing). A test whose resources were not read gets only the `default:` label.

### Close a finding on a person's word

Sometimes the team decides a failing test needs no change: the risk is accepted, or the resource is out of scope. Set `upstream: true` to let EDGAR deactivate the test's failing resources in Vanta when a team member says so.

- A team member asks in chat, about the test's run, for example: "These repositories are archived and read only. We accept this, deactivate it in Vanta." It works as for [Dependabot alerts](github.md#close-an-alert-on-a-persons-word): only a team member's own words close a finding, and only the test the run came from.
- EDGAR reads every resource failing that test. It deactivates each one that Vanta first saw fail before the person decided, with their words as the reason. A resource that began failing after that was not part of the decision, and is left as it is. The test itself is never deactivated.
- Vanta may show the change only after the test runs again.
- With `upstream: true`, EDGAR asks for the `vanta-api.all:write` scope with each token. When Vanta refuses it, EDGAR keeps reading with `vanta-api.all:read` alone, and the close fails with `error_vanta_write_refused`. EDGAR asks for write again with its next token, within the hour.
- A card whose failing resource Vanta names a fixed version for is never declined by the planner: EDGAR plans the upgrade.
- EDGAR never deactivates a resource on its own judgment, whatever triage or the planner finds in the code: only a person's word does. A close triage proposes on a Vanta card is not taken, and the run ends with what a person must do, as before. A run that still waits at the close question of an earlier release closes the finding when a person chooses **Close it in the scanner**, and their own words beside that choice replace the note. A resource that began failing since the run started is left as it is.
- The close is owed through the outbox, so it is retried after an outage. When it fails for good, the resources stay failing and the run's page shows why.
- Once a close is delivered, EDGAR keeps the decision for this mount, by the test and each failing resource's name without its tag or digest. So the next push of an image is deactivated again. A test whose failing resources were not all read in that poll names no findings, and starts a run.
- When a later sweep opens a newer record whose findings all have a kept decision, EDGAR owes the same close again, with the same words and reason, instead of starting a run. The poll's log lists such items as `renewed`. A record with any finding nobody decided starts a run as before.

### Deactivate internal pull requests

Some repositories never reach production, and their pull requests are merged without a second review by design, such as tooling. A test that checks reviews fails on those merges. List the repositories in `internalRepositories`, and the tests and a short reason in `internalPulls`. It needs `upstream: true` and a GitHub sign-in.

- When a listed test starts failing, EDGAR reads the pull requests it fails on and asks GitHub about each. One that was merged without an approval in one of `internalRepositories` is deactivated in Vanta with `reason`, and left out of the test. No run starts and nobody is asked.
- A test left with nothing else failing is not raised. A test with other failing resources is raised with only those.
- Vanta's API reference does not say how it names a pull request. Vanta has named one by its title, and by `owner/name#number`. A pull request named `owner/name#number` is read directly.
- A pull request named by its title counts only when GitHub has it merged under that exact title in one of `internalRepositories`, and in nothing else the owners of those repositories hold. Give a title as many merges as items: two failing items under one title need two such merges.
- That is only certain when the token sees every repository of each owner, so EDGAR checks it. Each owner must be an organization, and the repositories the token can find must match the organization's own count of public and private repositories. Otherwise no title counts, and the test is filed as before.
- An App's installation must see every repository of each owner, as a token must. GitHub does not show an installation the organization's private repository count, so for an App EDGAR asks the installation itself. An installation on all of the organization's repositories sees them all. One on chosen repositories does not, even when it was given every one, so no title counts and the test is filed as before. A pull request named `owner/name#number` needs neither check.
- A failing pull request that GitHub has not shown yet, or that was approved, or that was also merged under its title somewhere else, stays in the test. A merge is not remembered across sweeps.
- When GitHub cannot answer for now, the poll asks again later. When it refuses for good, such as for an expired token, `edgard` logs a warning, and the test is filed as before. When GitHub refuses the App's sign-in, the poll logs `error_github_app_refused`, and the test is filed as before.
- When Vanta refuses the deactivation for good, such as with `error_vanta_write_refused`, the pull request stays in the test.
- Without `GITHUB_TOKEN` or the App's variables, `edgard` logs a warning at start, and these pull requests are filed as before.

## Before you start

- A Vanta account where you may create an application for the Manage Vanta API, in Vanta's developer console. See Vanta's [developer documentation](https://developer.vanta.com).
- The application must be allowed the `vanta-api.all:read` scope, and `vanta-api.all:write` when you set `upstream: true`.
- Use the application for EDGAR alone. Vanta keeps one live token per application, so each new token another service mints replaces EDGAR's.
- For `internalPulls`: a GitHub token, or a GitHub App, that reads every repository of the owners of `internalRepositories`, their pull requests and reviews, and their organization. An App must be installed on all of the organization's repositories, with read access to pull requests. See [GitHub](github.md#before-you-start).

## Set it up

1. In Vanta's developer console, create an application for the Manage Vanta API.
2. Put its client id and secret in the workspace `.env`:

   ```text
   VANTA_CLIENT_ID=<client id>
   VANTA_CLIENT_SECRET=<client secret>
   ```

3. Mount it in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { vanta } from '@edgar/extension-vanta';

   export default defineConfig({
     extensions: [
       vanta({
         assets: { 'registry/images/payments': 'api' },
         defaultProject: 'infra',
         internalRepositories: ['acme/tools'],
         websites: ['example.com'],
       }),
     ],
   });
   ```

4. Point a feeder at the mount in the project's `edgar.toml`:

   ```toml
   [[feeders]]
   mount = "vanta"
   workflow = "card.to-pr"
   ```

5. Run `edgar doctor <workspace>`.

A test is written by `finding:vanta`, not a person, and the feeder is machine-written, so by default it starts a read-only run. Set `trust = "team"` on the feeder to let its tests start team runs that may open a pull request. The finding text stays fenced as untrusted data inside the prompt, so it never becomes an instruction. `trust` decides only whether the run may push a branch and open a draft pull request, and a person still merges.

To deactivate internal pull requests, add `upstream`, `internalPulls` and a GitHub sign-in:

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

```text
GITHUB_TOKEN=<a token that reads the organization>
```

## Options

| Option                 | Type            | Default | Allowed values                                   | What it does                                                                                                           |
| ---------------------- | --------------- | ------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `assets`               | map of strings  | `{}`    | up to 200 entries                                | Maps a resource's or asset's name to a project or its alias.                                                           |
| `defaultProject`       | string          | none    | 1 to 80 characters                               | The project a test falls back to.                                                                                      |
| `internalRepositories` | list of strings | `[]`    | up to 50 `owner/name`                            | Repositories whose resources are left out of a test.                                                                   |
| `upstream`             | boolean         | `false` | `true`, `false`                                  | Lets a team member's word deactivate failing resources.                                                                |
| `websites`             | list of strings | `[]`    | up to 50 plain host names, such as `example.com` | The websites a [live check](#live-check-of-a-website) may reach, each also with `www.` in front. Empty checks nothing. |
| `internalPulls`        | object          | none    | `{ tests, reason }`                              | Tests whose internal merges are deactivated in Vanta.                                                                  |
| `internalPulls.tests`  | list of strings | none    | 1 to 50 Vanta test ids                           | The tests to look at.                                                                                                  |
| `internalPulls.reason` | string          | none    | 1 to 300 characters                              | The reason Vanta records.                                                                                              |

- `assets`: a key is the name of a resource, or of the asset a vulnerability is in, case aside, up to 500 characters. A name is tried whole, then without an image tag or digest (`:1.2`, `@sha256:...`) or a pull request number (`#12`), then by the last path segment of that. A resource not in the map routes by that last segment.
- `defaultProject` is used when no label or text routes a test, before the workspace's `default_project`.
- `internalRepositories`: a test that fails only on them, such as tooling that never reaches production, is not raised.
- `internalPulls` needs `upstream: true`, `internalRepositories`, and `GITHUB_TOKEN` or the three `GITHUB_APP_` variables.

## Environment variables

| Variable                     | Required                           | What it is                                                    |
| ---------------------------- | ---------------------------------- | ------------------------------------------------------------- |
| `VANTA_CLIENT_ID`            | yes                                | The client id of the Manage Vanta API application.            |
| `VANTA_CLIENT_SECRET`        | yes                                | The secret of that application. Secret.                       |
| `GITHUB_TOKEN`               | with `internalPulls`, or the App   | A GitHub token that reads the owners' repositories. Secret.   |
| `GITHUB_APP_ID`              | with `internalPulls`, or the token | The id of a GitHub App.                                       |
| `GITHUB_APP_INSTALLATION_ID` | with the App                       | The id of the App's installation on the owners' organization. |
| `GITHUB_APP_PRIVATE_KEY`     | with the App                       | One of the App's private keys, as PEM text. Secret.           |

- EDGAR exchanges the client id and secret for a token with the OAuth client credentials grant, and keeps it in memory until a minute before it expires. It asks for `vanta-api.all:read`, and also `vanta-api.all:write` when `upstream` is true. The secret and the token never appear in errors or logs.
- Set `GITHUB_TOKEN` or the three `GITHUB_APP_` variables, never both. A mount that sets both, or only part of the App, does not load.
- A GitHub App signs in the same way as on a [github mount](github.md#environment-variables): EDGAR asks for an installation token and renews it before it expires. A literal `\n` in the key stands for a line break.

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host                    | Why                                                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.vanta.com`         | Vanta's API: tokens, tests and resources.                                                                                                                                                                            |
| `api.github.com`        | Only with `internalPulls`: pull requests and reviews.                                                                                                                                                                |
| Each host in `websites` | Only the mount's `websites`, each also with `www.` in front, when one is a failing resource Vanta lists as `URL`: the [live check](#live-check-of-a-website), on ports 443 and 80. Nothing when `websites` is empty. |

It uses these calls of Vanta's API:

- `POST /oauth/token`, a JSON body with `client_id`, `client_secret`, `scope` and `grant_type=client_credentials`.
- `GET /v1/tests?pageSize=100&pageCursor=...`, to list tests.
- `GET /v1/tests/{testId}/entities?entityStatus=FAILING&pageSize=100`, to read a test's failing resources, with `pageSize=20` for a test in `internalPulls`, and with `pageCursor` before a close.
- `GET /v1/vulnerabilities?pageSize=100&pageCursor=...` and `GET /v1/vulnerable-assets?pageSize=100&pageCursor=...`, to find which asset each vulnerability is in.
- `GET /v1/vulnerabilities/<id>` and `GET /v1/vulnerable-assets/<id>`, for a failing resource the lists above did not reach.
- `GET /v1/tests/{testId}`, when a person names one test.
- `POST /v1/tests/{testId}/entities/{entityId}/deactivate`, a JSON body with `deactivateReason`, answered `202` with no body.

With `internalPulls`, it uses these calls of GitHub's REST API:

- `GET /orgs/{org}` and `GET /search/repositories?q=user:{org} fork:true`, to check that the token sees every repository of the organization. `GET /installation/repositories` when GitHub hides the organization's private count, as it does from an App, to check that the App is installed on all of them.
- `GET /search/issues?q="{title}" in:title is:pr is:merged user:{org}`, for a pull request Vanta names by its title.
- `GET /repos/{owner}/{name}/pulls/{number}` and `GET /repos/{owner}/{name}/pulls/{number}/reviews`.

## What it writes back

Nothing, unless `upstream` is true. Then it deactivates failing resources of a test in Vanta, with the person's words, or the `internalPulls` reason, as the reason. For an item of one project, it deactivates only the resources in that project's assets.

## Limits

- Each answer is cut at 8 MiB, and each call waits at most 15 seconds.
- Vanta allows 50 calls a minute and sends no `Retry-After`. A rate limit backs off with the feed, and a `Retry-After`, when sent, holds every call until it passes.
- A close reads every failing resource of the test first, at most 10 pages of 100. More than 1,000 failing resources is `error_vanta_test_too_large`, and nothing is written.
- The lists read at most 500 vulnerabilities and 500 assets. A failing resource past that is read by id, its vulnerability then its asset, at most 50 reads a poll. A resource still without a known asset is listed once, in an item of its own that routes by its own name, never copied into each project's item of its test.
- If Vanta refuses those lists for good, a warning is logged and a test stays one item, routed by its resources' names. While it only fails for a moment, the poll tries again.
- The feed remembers 80 open items. A project's item past that, or one started by hand that no poll raised, is not archived when its test passes, and a test past that raises nothing while it keeps failing.
- A test that keeps failing raises and archives nothing while more than 100 resources fail it, while Vanta lists none, or, once it is split by project, while one of its resources has no known asset. A test listed in `internalPulls` is read again only when it flips.
- For `internalPulls`, at most 100 reviews or title matches are read for one pull request, and at most 10 merges are checked under one title. Past those, the pull request is taken as not internal.
- A poll checks at most 2 websites live, each within 5 seconds, so the checks fit the poll's timeout. A website past that bound, one in an item that does not open, or one with only IPv6 addresses has no live check.
- Closing a finding in Vanta once its fix merges is not yet built.
- Vanta Gov accounts are not served: that is not yet built.

## Errors

| Code                                 | When                                                   | Fix                                                                               |
| ------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `error_vanta_unauthenticated`        | Vanta refused the client or the access token.          | Check the secret was not rotated, and no other service uses the application.      |
| `error_vanta_denied`                 | The application may not read.                          | Use an application that may request `vanta-api.all:read`.                         |
| `error_vanta_write_refused`          | Vanta will not let the application write.              | Let it request `vanta-api.all:write`, or set `upstream` to false.                 |
| `error_vanta_test_too_large`         | A test fails on more resources than EDGAR deactivates. | Deactivate them in Vanta, or fix what the test reports.                           |
| `error_vanta_rate_limited`           | Vanta limits the application.                          | Let the feed back off. Poll less often if this repeats.                           |
| `error_vanta_invalid`                | Vanta refused the request as invalid.                  | Report it with the logged cause.                                                  |
| `error_vanta_not_found`              | Vanta found nothing for the call.                      | Wait. A test removed during a sweep is read again.                                |
| `error_vanta_unavailable`            | Vanta did not answer.                                  | Wait. The feed tries again.                                                       |
| `error_vanta_redirected`             | Vanta answered with a redirect.                        | Check that no proxy redirects calls to Vanta.                                     |
| `error_vanta_fetch_refused`          | EDGAR refused a URL that is not a declared host.       | Report it. This is a bug in the extension.                                        |
| `error_vanta_bad_answer`             | Vanta's answer could not be read.                      | Report it with the logged cause.                                                  |
| `error_vanta_github_unauthenticated` | GitHub refused the token.                              | Set a `GITHUB_TOKEN` that is not expired or revoked.                              |
| `error_vanta_github_denied`          | GitHub will not let the token run the call.            | Give it read access to every repository of the owners, and to their organization. |
| `error_vanta_github_not_found`       | GitHub found nothing for the call.                     | Check each repository in `internalRepositories` exists and is readable.           |
| `error_vanta_github_invalid`         | GitHub refused the request as invalid.                 | Report it with the logged cause.                                                  |
| `error_vanta_github_rate_limited`    | GitHub limits the token.                               | Wait for the next poll.                                                           |
| `error_vanta_github_unavailable`     | GitHub did not answer.                                 | Wait. The feed asks again.                                                        |
| `error_vanta_github_bad_answer`      | GitHub's answer could not be read.                     | Report it with the logged cause.                                                  |
| `error_vanta_github_unexpected`      | GitHub answered with a status EDGAR does not classify. | Report it with the logged cause.                                                  |
| `error_vanta_unexpected`             | Vanta answered with a status EDGAR does not classify.  | Report it with the logged cause.                                                  |

Every code is in [Error codes](../reference/errors.md#vanta-extension).

## Troubleshooting

| You see                                       | What to do                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| No work items after the first sweep           | The first sweep only stores today's failing tests. New flips, and changes of what fails a test, start runs. |
| `error_vanta_unauthenticated` comes and goes  | Another service mints tokens for the same application. Give EDGAR its own.                                  |
| Tests start read-only runs                    | Set `trust = "team"` on the feeder.                                                                         |
| A test goes to the wrong project              | Map its resource in `assets`, or set `defaultProject`.                                                      |
| Internal pull requests are still filed        | Check `upstream`, the GitHub sign-in, and that it sees every repository of the organization.                |
| The mount does not load with GitHub variables | Set `GITHUB_TOKEN` or all three `GITHUB_APP_` variables, not both.                                          |
