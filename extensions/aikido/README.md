# @edgar/extension-aikido

Turns open Aikido security issues into work items. It fills one slot, the **feeder**, and only reads.

- Each issue group, as Aikido groups them, becomes one work item, or one per project when its places name several. Code, dependency, cloud and container findings are all included.
- The item carries the worst severity of the group, its type, and every place Aikido found it: repository, image or cloud, file and line, package, installed and fixed versions, and CVE.
- When a group is no longer open, because it was fixed, ignored or snoozed, its work item is archived.

## Token

Create a REST API client in Aikido, on the integrations page under the public REST API. A workspace admin can do it.

- Give the client only the `issues:read` permission. The extension never writes to Aikido.
- Put its client id in `AIKIDO_CLIENT_ID` and its secret in `AIKIDO_CLIENT_SECRET`.

Edgar exchanges the two for an access token with the OAuth client credentials grant, sends them only as HTTP Basic to the token endpoint, and keeps the token in memory until a minute before it expires. The secret and the token never appear in errors or logs.

## Options

```ts
aikido({
  region: 'eu',
  locations: { 'shared-frontend': 'web' },
  defaultProject: 'api',
  minSeverity: 'medium',
  maxPerPoll: 10,
});
```

- `region`: where the Aikido account lives: `eu`, `us`, `au` or `me`. Defaults to `eu`.
- `locations`: a map from a place (repository, image or cloud, case aside) to a project name or alias, at most 200. A name is tried whole, then without an image tag or digest (`:1.2`, `@sha256:...`) or a pull request number (`#12`), then by the last path segment of that. Defaults to none.
- `defaultProject`: the project a finding falls back to when no label or text routes it. Defaults to none.
- `minSeverity`: the least severity raised, `low`, `medium`, `high` or `critical`. Defaults to `low`, every finding.
- `maxPerPoll`: the most new groups raised in one poll, 1 to 500, worst first. Defaults to no cap.
- `placelessTypes`: the issue types raised when a group names no repository, image or cloud, at most 20. Defaults to `ai_pentest`, since a pentest names the application it tested. Any other group without a place, such as an account setting, has no code to change and is left out.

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
- The position remembers the open items of the last poll. An item missing from a full read is archived, so a gone group archives all of its items. A read that stops at the page bound, or has an issue that does not parse, archives nothing.
- Every place is vendor text. It is fenced as untrusted data before an agent sees it.
- Each item is labelled `svc:<project>` for every place, mapped through `locations` or else by its last path segment, and `default:<project>` when `defaultProject` is set. The engine routes a shared mount's items by these labels.
- When a group's places name more than one project, it becomes one work item per project, with the upstream id `<group>:<project>`, that project's places, the issues that name no place, and only that project's `svc:` label. A group whose places name one project keeps its plain `<group>` id. Once split, a group stays split while it is open, and a project that no longer has open issues in it has its item archived. Two aliases of one project, or a place that names no project, still make items of their own, so map such places in `locations` to the project's name.
- Issues below `minSeverity` are left out before grouping, so a group that falls below the floor is archived like a closed one.
- A group none of whose issues names a repository, image or cloud is left out unless its type is in `placelessTypes`, so it starts no run and is archived if an earlier poll raised it.
- With `maxPerPoll`, every group the last poll raised is kept up to date, and new groups are raised worst first up to the cap. The rest are raised by later polls.

## Limits

- At most 2,000 open issues are read per poll, and each answer is cut at 8 MiB.
- The position follows at most 150 open groups and 100 items of split groups. An item past that bound is still raised, but it is not archived when it closes.
- Aikido allows 20 calls a minute per workspace. A rate limit's `Retry-After` holds every call until it passes; other failures back off with the feed.
- An Aikido item is written by `finding:aikido` and the feeder is machine-written, so it starts a read-only run unless its feeder entry sets `trust = "team"`. The finding text stays fenced as untrusted data either way.
- Closing a finding in Aikido once its fix merges is not yet built.
