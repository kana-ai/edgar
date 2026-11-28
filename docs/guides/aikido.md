# Aikido

The `aikido` extension turns open Aikido security issues into work items. It is a **feeder** and only reads. Each issue group, as Aikido groups them, is one work item with its severity and every repository, image, file and package where Aikido found it. When a group is fixed, ignored or snoozed, its work item is archived.

## The smallest example

```ts
import { aikido } from '@edgar/extension-aikido';

aikido({ region: 'eu' });
```

```toml
[[feeders]]
mount = "aikido"
workflow = "card.to-pr"
```

## Options

| Option   | Default | Meaning                                                   |
| -------- | ------- | --------------------------------------------------------- |
| `region` | `eu`    | Where the Aikido account lives: `eu`, `us`, `au` or `me`. |

## Environment

| Variable               | Required | Meaning                                                                    |
| ---------------------- | -------- | -------------------------------------------------------------------------- |
| `AIKIDO_CLIENT_ID`     | yes      | The id of an Aikido REST API client. Give it only the `issues:read` right. |
| `AIKIDO_CLIENT_SECRET` | yes      | The secret of that client.                                                 |

The extension may reach only the Aikido host of its region.

## What it does

Each poll reads every open issue and groups them. A group's text is fenced as untrusted data. A group that disappears from a full read is archived. An item has no person as author, so it starts a read-only run unless your access rules say otherwise. Limits and endpoints are in the package's [README](../../extensions/aikido/README.md).

## When something fails

| You see                        | What to do                                                       |
| ------------------------------ | ---------------------------------------------------------------- |
| `error_aikido_unauthenticated` | The client was deleted or the secret is wrong. Check the region. |
| `error_aikido_denied`          | Give the client the `issues:read` right.                         |
| `error_aikido_rate_limited`    | Aikido allows 20 calls a minute. Poll less often.                |

Every code is in [Error codes](../reference/errors.md#aikido-extension).
