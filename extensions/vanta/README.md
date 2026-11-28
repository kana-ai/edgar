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
vanta();
```

There are no options.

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

## Limits

- Each answer is cut at 8 MiB.
- Vanta allows 50 calls a minute and sends no `Retry-After`; a rate limit backs off with the feed, and a `Retry-After`, when sent, holds every call until it passes.
- A Vanta item has no person as author, so it starts a read-only run unless the project's access rules say otherwise.
- Vanta Gov accounts are not served; not yet built.
