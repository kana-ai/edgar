# Aikido

The `aikido` extension turns open Aikido security issues into work items. It is a **feeder** and only reads. Each issue group, as Aikido groups them, is one work item, or one per project when its places name several, with its severity and every repository, image, file and package where Aikido found it. When a group is fixed, ignored or snoozed, its work item is archived.

## The smallest example

```ts
import { aikido } from '@edgar/extension-aikido';

aikido({ region: 'eu' });
```

With routing, a floor and a cap:

```ts
aikido({
  region: 'eu',
  locations: { 'shared-frontend': 'web' },
  defaultProject: 'api',
  minSeverity: 'medium',
  maxPerPoll: 10,
});
```

```toml
[[feeders]]
mount = "aikido"
workflow = "card.to-pr"
```

## Options

| Option           | Default          | Meaning                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `region`         | `eu`             | Where the Aikido account lives: `eu`, `us`, `au` or `me`.                                                                                                                                                                                                                                                                           |
| `locations`      | `{}`             | A map from a place Aikido names (a repository, image or cloud, case aside) to a project name or alias. At most 200. A name is tried whole, then without an image tag or digest (`:1.2`, `@sha256:...`) or a pull request number (`#12`), then by the last path segment of that. A place not in the map routes by that last segment. |
| `defaultProject` | none             | The project a finding falls back to when no label or text routes it, before the workspace's `default_project`.                                                                                                                                                                                                                      |
| `minSeverity`    | `low`            | The least severity raised: `low`, `medium`, `high` or `critical`. A group below it counts as not open, so a raised group that falls below it is archived.                                                                                                                                                                           |
| `maxPerPoll`     | none             | The most new groups raised in one poll, 1 to 500, worst first. The rest wait for the next poll. Groups already raised are always kept up to date.                                                                                                                                                                                   |
| `placelessTypes` | `["ai_pentest"]` | The issue types raised when a group names no repository, image or cloud. Any other such group, such as an account setting, has no code to change and is left out. At most 20.                                                                                                                                                       |

## Environment

| Variable               | Required | Meaning                                                                    |
| ---------------------- | -------- | -------------------------------------------------------------------------- |
| `AIKIDO_CLIENT_ID`     | yes      | The id of an Aikido REST API client. Give it only the `issues:read` right. |
| `AIKIDO_CLIENT_SECRET` | yes      | The secret of that client.                                                 |

The extension may reach only the Aikido host of its region.

## What it does

Each poll reads every open issue and groups them. A group's text is fenced as untrusted data. A group that disappears from a full read is archived. A group that names no repository, image or cloud is raised only when its type is in `placelessTypes`. Each group is labelled `svc:<project>` for every place it names, and `default:<project>` when `defaultProject` is set. When a group's places name more than one project, it becomes one work item per project, with the upstream id `<group>:<project>`, that project's places, the issues that name no place, and only that project's `svc:` label. A group whose places name one project keeps its plain `<group>` id. Once split, a group stays split while it is open, and a project that no longer has open issues in it has its item archived. Map the places that are aliases of one project in `locations` to its name, so they make one item. Items are labelled this way so several projects can share one mount through [`[routing]`](../reference/configuration.md#routing). Limits and endpoints are in the package's [README](../../extensions/aikido/README.md).

## Let findings open pull requests

A finding is written by `finding:aikido`, not a person, so by default it starts a read-only run. When the scanner watches your own code, set `trust = "team"` on the feeder:

```toml
[[feeders]]
mount = "aikido"
workflow = "card.to-pr"
trust = "team"
```

The finding text stays fenced as untrusted data inside the prompt, so it never becomes an instruction; `trust` decides only whether the run may push a branch and open a draft pull request, and a person still merges.

An `open_source` or `docker_container` finding is a dependency to move. With `batch` on a team feeder, such findings of one sweep for a project share one run and one pull request. Code, secret and cloud findings each run alone. See `batch` in the [configuration reference](../reference/configuration.md#feeders).

## When something fails

| You see                        | What to do                                                       |
| ------------------------------ | ---------------------------------------------------------------- |
| `error_aikido_unauthenticated` | The client was deleted or the secret is wrong. Check the region. |
| `error_aikido_denied`          | Give the client the `issues:read` right.                         |
| `error_aikido_rate_limited`    | Aikido allows 20 calls a minute. Poll less often.                |

Every code is in [Error codes](../reference/errors.md#aikido-extension).
