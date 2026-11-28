# @edgar/extension-aikido

Turns open Aikido security issues into work items. It fills one slot, the **feeder**, and only reads.

- Each issue group, as Aikido groups them, becomes one work item. Code, dependency, cloud and container findings are all included.
- The item carries the worst severity of the group, its type, and every place Aikido found it: repository, image or cloud, file and line, package, installed and fixed versions, and CVE.
- When a group is no longer open, because it was fixed, ignored or snoozed, its work item is archived.

## Token

Create a REST API client in Aikido, on the integrations page under the public REST API. A workspace admin can do it.

- Give the client only the `issues:read` permission. The extension never writes to Aikido.
- Put its client id in `AIKIDO_CLIENT_ID` and its secret in `AIKIDO_CLIENT_SECRET`.

Edgar exchanges the two for an access token with the OAuth client credentials grant, sends them only as HTTP Basic to the token endpoint, and keeps the token in memory until a minute before it expires. The secret and the token never appear in errors or logs.

## Options

```ts
aikido({ region: 'eu' });
```

- `region`: where the Aikido account lives: `eu`, `us`, `au` or `me`. Defaults to `eu`.

## Variables

| Variable               | Required | Meaning                            |
| ---------------------- | -------- | ---------------------------------- |
| `AIKIDO_CLIENT_ID`     | yes      | The id of the REST API client.     |
| `AIKIDO_CLIENT_SECRET` | yes      | The secret of the REST API client. |

A mount can read them under other names, as `{ environment: { AIKIDO_CLIENT_SECRET: 'SECURITY_AIKIDO_SECRET' } }`.

## Hosts

It calls the host of its region only: `app.aikido.dev`, `app.us.aikido.dev`, `app.au.aikido.dev` or `app.me.aikido.dev`.

## Endpoints

From the public API reference at apidocs.aikido.dev:

- `POST /api/oauth/token` with `grant_type=client_credentials` ("Get access token").
- `GET /api/public/v1/issues/export?format=json&filter_status=open&per_page=500&page=N` ("Export all issues").

## How it reads

- Each poll reads every open issue, 500 a page, at most 4 pages, and groups them by `group_id`.
- An item's version is the newest `actionable_at` of its issues, so a group that changes or opens again becomes a new version.
- The position remembers the open groups of the last poll. A group missing from a full read is archived. A read that stops at the page bound, or has an issue that does not parse, archives nothing.
- Every place is vendor text. It is fenced as untrusted data before an agent sees it.

## Limits

- At most 2,000 open issues are read per poll, and each answer is cut at 8 MiB.
- The position follows at most 150 open groups. A group past that bound is still raised, but it is not archived when it closes.
- Aikido allows 20 calls a minute per workspace. A rate limit's `Retry-After` holds every call until it passes; other failures back off with the feed.
- An Aikido item has no person as author, so it starts a read-only run unless the project's access rules say otherwise.
