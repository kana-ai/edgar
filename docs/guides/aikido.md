# Aikido

The `aikido` extension turns open Aikido security issues into work items, and fills one slot: a feeder.

## What it does

- Each issue group, as Aikido groups them, is one work item, or one per project when its places name several. Code, dependency, cloud and container findings are all included.
- The item carries the worst severity of the group, its type, and every place Aikido found it: repository, image or cloud, file and line, package, installed and fixed versions, and CVE.
- The worst severity sets how soon the card wants work: `critical` is urgent, `high` is high, `medium` is normal and `low` is low. A severity Aikido adds later leaves the card normal.
- When a group is no longer open, because it was fixed, ignored or snoozed, its work item is archived.
- It only reads, unless you let a person's word close a finding in Aikido. See [Close a finding on a person's word](#close-a-finding-on-a-persons-word).

### How it reads

- Each poll reads every open issue and groups them by `group_id`.
- An item's version is the newest `actionable_at` of its issues, so a group that changes or opens again becomes a new version.
- The feed position remembers the open items of the last poll. An item missing from a full read is archived, so a gone group archives all of its items. A read that stops at the page bound, or has an issue that does not parse, archives nothing.
- Every place is vendor text. A group's text is fenced as untrusted data before an agent sees it.
- Issues below `minSeverity` are left out before grouping, so a group that falls below the floor is archived like a closed one.
- A group none of whose issues names a repository, image or cloud is left out unless its type is in `placelessTypes`. It starts no run, and is archived if an earlier poll raised it.
- With `maxPerPoll`, every group the last poll raised is kept up to date, and new groups are raised worst first up to the cap. The rest are raised by later polls.

### Routing to projects

- Each item is labelled `svc:<project>` for every place it names, mapped through `locations` or else by the place's last path segment. It is also labelled `default:<project>` when `defaultProject` is set. The engine routes a shared mount's items by these labels, so several projects can share one mount through [`[routing]`](../reference/configuration.md#routing).
- When a group's places name more than one project, it becomes one work item per project. Each has the upstream id `<group>:<project>`, that project's places and only that project's `svc:` label. The issues that name no place go once into one more item, with the group's own id, which routes by their names, so no issue is worked by two projects.
- A group whose places name one project keeps its plain `<group>` id.
- Once split, a group stays split while it is open. A project that no longer has open issues in it has its item archived.
- Two aliases of one project, or a place that names no project, still make items of their own. Map such places in `locations` to the project's name, so they make one item.

### Close a finding on a person's word

Sometimes the team decides a finding needs no change: the risk is accepted, or the code is never deployed. Set `upstream: true` to let EDGAR ignore the finding in Aikido when a team member says so.

- A team member asks in chat, about the finding's run, for example: "These are test fixtures that are never deployed. We accept this, ignore it in Aikido." It works as for [Dependabot alerts](github.md#close-an-alert-on-a-persons-word): only a team member's own words close a finding, and only the item the run came from.
- EDGAR first reads every open issue of the group.
- For an item with a plain `<group>` id, it ignores the whole group, with the person's words as the reason. When an issue of the group was first found after the person decided, the group is left open with `error_aikido_group_changed`, since that issue was not part of the decision. A group with no open issue is left as it is.
- For an item of one project, `<group>:<project>`, EDGAR ignores, one by one, only the issues whose places map to that project and that Aikido found before the person decided. The group's other projects, and its issues that name no place, stay open.
- Triage, or the planner when it declines the card, may also propose the close itself, when it checked in the code that the whole finding is wrong (`inaccurate`) or names what the code does not use (`unused`). It quotes 1 to 5 lines of the project's own repository that show the code it checked. EDGAR reads each file on the default branch, and closes the finding itself, with that note, only when every quoted line is there and every commit it cites is on the default branch. The lines must quote every file the finding names, a line in the file itself or, when that file is a manifest or lockfile, in another manifest beside it, such as the package.json beside a yarn.lock; a finding that names none is never closed by EDGAR. An item that lists the issues of a group split across projects, or whose group holds an issue with no file, names no files, since ignoring it in Aikido ignores every issue it lists, so EDGAR never closes it itself. A file it cannot read closes nothing, and a forge that is down is tried again later. A run that carries a batch of findings closes only those whose own files the lines quote, and works the others. The comment on the card lists the lines the close rests on. EDGAR says on the card what it decided and why. A close EDGAR cannot take goes back to triage once with what failed, and when the second answer still does not hold, EDGAR works the finding instead of asking anyone. EDGAR never closes an issue Aikido gives a patched version for, and never closes one because a risk is accepted: the run fixes it. A run that still waits at the close question of an earlier release closes the finding when a person chooses **Close it in the scanner**, and their own words beside that choice replace the note. An issue found since the run started was not part of the decision.
- The close is owed through the outbox, so it is retried after an outage. When it fails for good, the finding stays open and the run's page shows why.
- Once a close is delivered, EDGAR keeps the decision for this mount, by the item's own id, `<group>` or `<group>:<project>`. The group, or that project's part of it, is ignored again when it opens again. When a later sweep opens a newer record whose findings all have a kept decision, EDGAR owes the same close again, with the same words and reason, instead of starting a run. The poll's log lists such items as `renewed`. A record with any finding nobody decided starts a run as before.

## Before you start

- An Aikido account, and a workspace admin who can create a REST API client. See Aikido's [public API reference](https://apidocs.aikido.dev).
- The client needs the `issues:read` right. With `upstream: true`, it also needs `issues:write`. Without `upstream`, the extension never writes to Aikido.
- The region your Aikido account lives in.

## Set it up

1. In Aikido, create a REST API client on the integrations page, under the public REST API. Give it `issues:read`, and `issues:write` if you will set `upstream: true`.
2. Put its id and secret in the workspace `.env`:

   ```text
   AIKIDO_CLIENT_ID=<client id>
   AIKIDO_CLIENT_SECRET=<client secret>
   ```

3. Mount it in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { aikido } from '@edgar/extension-aikido';

   export default defineConfig({
     extensions: [
       aikido({
         region: 'eu',
         locations: { 'shared-frontend': 'web' },
         defaultProject: 'api',
         minSeverity: 'medium',
         maxPerPoll: 10,
       }),
     ],
   });
   ```

4. Point a feeder at the mount in the project's `edgar.toml`:

   ```toml
   [[feeders]]
   mount = "aikido"
   workflow = "card.to-pr"
   ```

5. To let findings open pull requests, set `trust = "team"` on that feeder. See [Let findings open pull requests](#let-findings-open-pull-requests).
6. Run `edgar doctor <workspace>`.

### Let findings open pull requests

A finding is written by `finding:aikido`, not a person, and the feeder is machine-written, so by default it starts a read-only run. When the scanner watches your own code, set `trust = "team"` on the feeder:

```toml
[[feeders]]
mount = "aikido"
workflow = "card.to-pr"
trust = "team"
```

The finding text stays fenced as untrusted data inside the prompt, so it never becomes an instruction. `trust` decides only whether the run may push a branch and open a draft pull request, and a person still merges.

An `open_source` or `docker_container` finding is a dependency to move. With `batch` on a team feeder, such findings of one sweep for a project share one run and one pull request. Code, secret and cloud findings each run alone. An `open_source` finding also names each package with its repository and ecosystem as a fix target, the ecosystem read from the manifest or lock file it names, so triage can tell a finding another run already fixes. A group that holds a `docker_container` finding names none, since the export does not say which system its package is from. See `batch` and fix targets in [`[[feeders]]`](../reference/configuration.md#feeders).

## Options

| Option           | Type            | Default          | Allowed values                      | What it does                                          |
| ---------------- | --------------- | ---------------- | ----------------------------------- | ----------------------------------------------------- |
| `region`         | string          | `eu`             | `eu`, `us`, `au`, `me`              | Where the Aikido account lives.                       |
| `locations`      | map of strings  | `{}`             | up to 200 entries                   | Maps a place Aikido names to a project name or alias. |
| `defaultProject` | string          | none             | 1 to 80 characters                  | The project a finding falls back to.                  |
| `minSeverity`    | string          | `low`            | `low`, `medium`, `high`, `critical` | The least severity raised.                            |
| `maxPerPoll`     | integer         | none             | 1 to 500                            | The most new groups raised in one poll, worst first.  |
| `placelessTypes` | list of strings | `["ai_pentest"]` | up to 20 types                      | Issue types raised when a group names no place.       |
| `upstream`       | boolean         | `false`          | `true`, `false`                     | Lets a team member's word ignore a finding in Aikido. |

- `locations`: a key is a repository, image or cloud name, case aside, up to 300 characters. A name is tried whole, then without an image tag or digest (`:1.2`, `@sha256:...`) or a pull request number (`#12`), then by the last path segment of that. A place not in the map routes by that last segment.
- `defaultProject` is used when no label or text routes a finding, before the workspace's `default_project`.
- A group below `minSeverity` counts as not open, so a raised group that falls below it is archived.
- With `maxPerPoll`, the rest wait for the next poll. Groups already raised are always kept up to date.
- `placelessTypes` defaults to `ai_pentest`, since a pentest names the application it tested. Any other group without a place, such as an account setting, has no code to change and is left out.

## Environment variables

| Variable               | Required | What it is                            |
| ---------------------- | -------- | ------------------------------------- |
| `AIKIDO_CLIENT_ID`     | yes      | The id of the Aikido REST API client. |
| `AIKIDO_CLIENT_SECRET` | yes      | The secret of that client. Secret.    |

EDGAR exchanges the two for an access token with the OAuth client credentials grant. It sends them only as HTTP Basic to the token endpoint, and keeps the token in memory until a minute before it expires. The secret and the token never appear in errors or logs.

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host                | Why                          |
| ------------------- | ---------------------------- |
| `app.aikido.dev`    | The API, for `region: 'eu'`. |
| `app.us.aikido.dev` | The API, for `region: 'us'`. |
| `app.au.aikido.dev` | The API, for `region: 'au'`. |
| `app.me.aikido.dev` | The API, for `region: 'me'`. |

A mount calls only the host of its region. It uses these calls of Aikido's public API:

- `POST /api/oauth/token` with `grant_type=client_credentials`, to get an access token.
- `GET /api/public/v1/issues/export?format=json&filter_status=open&per_page=500&page=N`, to read the open issues, with `filter_issue_group_id` before a close.
- `PUT /api/public/v1/issues/groups/{issue_group_id}/ignore` with `reason`, to ignore a group.
- `PUT /api/public/v1/issues/{issue_id}/ignore` with `reason`, to ignore one issue.

## What it writes back

Nothing, unless `upstream` is true. Then it ignores a group, or some of its issues, in Aikido, with the person's words as the reason.

## Limits

- Each poll reads at most 4 pages of 500, so 2,000 open issues. Each answer is cut at 8 MiB, and each call waits at most 15 seconds.
- The feed position follows at most 150 open groups and 100 items of split groups. An item past that bound is still raised, but it is not archived when it closes.
- Aikido allows 20 calls a minute per workspace. A rate limit's `Retry-After` holds every call until it passes. Other failures back off with the feed.
- A close reads every open issue of the group first, at most 4 pages of 500. It writes nothing when there are more, with `error_aikido_group_too_large`.
- Closing a finding in Aikido once its fix merges is not yet built.

## Errors

| Code                           | When                                                          | Fix                                                           |
| ------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------- |
| `error_aikido_unauthenticated` | Aikido refused the client or the access token.                | Check the client id, its secret and the `region` option.      |
| `error_aikido_denied`          | The client may not read.                                      | Give the client `issues:read`.                                |
| `error_aikido_write_refused`   | The client may not write, so a close was not done.            | Give the client `issues:write`, or set `upstream` to false.   |
| `error_aikido_item_unknown`    | An item is not an Aikido group or a project of one.           | Report it with the logged cause.                              |
| `error_aikido_group_changed`   | A group has an issue found after the person decided.          | Look at the group in Aikido, then ask again.                  |
| `error_aikido_group_too_large` | A group has more open issues than EDGAR reads before a close. | Ignore the issues in Aikido.                                  |
| `error_aikido_rate_limited`    | Aikido limits the client until a time it names.               | Wait. Poll less often if this repeats.                        |
| `error_aikido_invalid`         | Aikido refused the request as invalid.                        | Report it with the logged cause.                              |
| `error_aikido_not_found`       | Aikido found nothing for the call.                            | Check the `region` option.                                    |
| `error_aikido_unavailable`     | Aikido did not answer.                                        | Wait. The feed tries again.                                   |
| `error_aikido_redirected`      | Aikido answered with a redirect.                              | Check the `region` option, and that no proxy redirects calls. |
| `error_aikido_fetch_refused`   | EDGAR refused a URL that is not a declared host.              | Report it. This is a bug in the extension.                    |
| `error_aikido_bad_answer`      | Aikido's answer could not be read.                            | Report it with the logged cause.                              |
| `error_aikido_unexpected`      | Aikido answered with a status EDGAR does not classify.        | Report it with the logged cause.                              |

Every code is in [Error codes](../reference/errors.md#aikido-extension).

## Troubleshooting

| You see                                       | What to do                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `error_aikido_unauthenticated` on a new mount | Check `region`: an account lives in one region only.                         |
| Findings start read-only runs                 | Set `trust = "team"` on the feeder.                                          |
| A finding goes to the wrong project           | Map its place in `locations`, or set `defaultProject`.                       |
| One group makes several items for one project | Two names of one project route apart. Map them in `locations` to one name.   |
| An account setting finding never shows        | It names no place. Add its type to `placelessTypes` only if code can fix it. |
| A closed group is not archived                | The poll stopped at its page bound, or the position follows too many groups. |
