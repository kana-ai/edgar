# @edgar/extension-vanta

Turns failing Vanta tests into work items. It fills one slot, the **feeder**, and only reads.

- A test that needs attention becomes an open work item, with its failing resources and its remediation text.
- A test that passes again, or no longer applies, archives its work item.

## Token

Create an application for the Manage Vanta API in Vanta's developer console.

- Edgar asks only for the `vanta-api.all:read` scope, which reads and never writes.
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

## Variables

| Variable              | Required | Meaning                            |
| --------------------- | -------- | ---------------------------------- |
| `VANTA_CLIENT_ID`     | yes      | The id of the API application.     |
| `VANTA_CLIENT_SECRET` | yes      | The secret of the API application. |

A mount can read them under other names, as `{ environment: { VANTA_CLIENT_SECRET: 'COMPLIANCE_VANTA_SECRET' } }`.

## Hosts

It calls `api.vanta.com` only.

## Endpoints

From the Vanta developer documentation at developer.vanta.com:

- `POST /oauth/token`, a JSON body with `client_id`, `client_secret`, `scope` and `grant_type=client_credentials`.
- `GET /v1/tests?pageSize=100&pageCursor=...` ("List tests").
- `GET /v1/tests/{testId}/entities?entityStatus=FAILING&pageSize=20` ("Get test entities by test ID").

## How it reads

- It sweeps every test, 100 a page, one page per poll, until the last page. A sweep then starts again.
- The first sweep takes every failing test as history: it is stored, and starts no run.
- Later sweeps take each test whose latest flip came after the last sweep began, less five minutes. A test that needs attention opens its item; one that is `OK`, `DEACTIVATED` or `NOT_APPLICABLE` archives it. A test `IN_PROGRESS` or `INVALID` changes nothing.
- An item's version is the test's latest flip, so a test that fails again becomes a new version of the same item.
- For each newly failing test it reads the first 20 failing resources, for at most 10 tests a poll.
- The test's name, description, failure text, remediation text and resources are vendor text. Each is fenced as untrusted data.
- Each item is labelled `svc:<project>` for every failing resource read, mapped through `assets` or else by its last path segment without a tag, digest or number, and `default:<project>` when `defaultProject` is set.
- A resource whose name is an internal repository, or starts with it and a character such as `#`, `/` or a space, is left out. A test whose resources read were all internal, with no more to read, is not raised.

## Limits

- Each answer is cut at 8 MiB.
- Vanta allows 50 calls a minute and sends no `Retry-After`; a rate limit backs off with the feed, and a `Retry-After`, when sent, holds every call until it passes.
- A Vanta item is written by `finding:vanta` and the feeder is machine-written, so it starts a read-only run unless its feeder entry sets `trust = "team"`.
- Closing a finding in Vanta once its fix merges is not yet built; the extension only reads.
- Vanta Gov accounts are not served; not yet built.
