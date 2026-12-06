# Writing an extension

An extension is a TypeScript module that calls `defineExtension` from `@edgar/core`. This guide builds one step by step. The full, working code is in [examples/custom-extension](../../examples/custom-extension/README.md): a status page whose incidents become work items.

Read [Extensions](../concepts/extensions.md) first for the slots and the context.

## 1. Declare it

```ts
import { defineExtension } from '@edgar/core';
import { z } from 'zod';

export const statusPage = defineExtension({
  name: 'status-page',
  title: 'Status Page',
  version: '0.1.0',
  options: z.strictObject({ path: z.string().default('/api/incidents.json') }).prefault({}),
  environment: z.object({}),
  hosts: ['status.example.com'],
  feeder: (context) => ({ poll: (position, signal) => pollIncidents(context, position, signal) }),
});
```

| Field         | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`        | The extension's name. It is also the default mount id, so it follows the mount id rules in [Configuration](../reference/configuration.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `version`     | A version such as `0.1.0`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `options`     | A zod schema. Use `strictObject` so a misspelled option is an error. Add `.prefault({})` when every option has a default, so `statusPage()` works.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `environment` | A zod object of the variables it reads. Wrap a token in `secret` from `@edgar/core`: the value then prints as `[secret]` and only `reveal()` returns it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `hosts`       | Up to 32 exact host names it may reach, or `*.` and a name for one label under it, such as `*.slack.com`. No IP addresses. Nothing else is reachable through the context's `fetch` and `connect`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `links`       | Optional. Up to 32 host names the links to its own cards and items are on, in the same form as `hosts`. A tracker sets its web address here, so text EDGAR posts on a forge of another mount, to a repository not known to be private, drops a link to one of its cards. A forge sets `repositoryPrivate`, its word on a repository's visibility, and `repositoryOf`, the repository of one of its items; without them every text it posts is filtered. A tracker must declare `keyPrefixes`, the prefixes of every card key of its workspace, not only of the cards the mount reads, which also tell which key in a pull request under review names one of its cards: the keys its settings name joined with those it reads when first asked, never while the mount is built. A failed read answers a failure, never a shorter list. A tracker whose cards never take a key's shape, such as forge issues named `owner/name#12`, answers an empty list on purpose. A tracker that lacks it does not compile, and the configuration check refuses it. A tracker may also set `cardOf(key)`, which finds a card by its short key and answers its id, key and link, or nothing when it has no such card; a failed read answers a failure. Only a tracker with `cardOf` has its cards named by a pull request under review. |

A definition that breaks a rule throws `BrokenDefinition` when the module loads. That is a bug in the extension, not a user error.

## 2. Build each capability from the context

Each slot is a function of the context: `mountId`, `options`, `environment`, `fetch`, `connect`, `state`, `log`, `failures` and `secrets`. Use them; do not reach around them.

- `fetch` allows only https to `hosts`, and never follows a redirect. Any other URL throws `FetchRefused`.
- `state` is a small key-value store for this mount only. A write names the version it replaces, so two workers never overwrite each other.
- `log` takes plain values only, so it cannot print a secret.
- `failures` holds EDGAR's own failed runs as log lines. `edgard` gives them only to an `edgar-self` mount; any other mount reads `error_extension_failures_unavailable`.
- `secrets` is the workspace's one secret store. `read(name, signal)` answers a `Secret`; a missing one is a failure of kind `not_found`. With no store mounted, `ACME_TOKEN` is read from the variable `EDGAR_SECRET_ACME_TOKEN` only. See [Secrets](../concepts/extensions.md#secrets).

## 3. Return failures as values

A capability never throws for a failure a correct program expects: a refused token, a rate limit, a missing record. It returns `err(...)` with a `ProviderError`:

- a problem from the extension's own error catalog, with `kind`, `description` and `fix`;
- `retry`: `permanent`, `temporary` or `exhausted`. Only rows you list as `temporary` are retried. Everything else is `permanent`;
- `progress`: how far the request got, from `not_sent` to `refused`. EDGAR resends a write that may have reached the server only when the write is safe to repeat.

Keep one table from HTTP status or vendor code to these facts, and test it with real answers from the service. Throw only for a broken invariant, which is a bug.

A rate limit is a failure of kind `rate_limited`, with `retryAt` set to when the service said the call may be sent again. A feed's poll that ends this way counts as no failure: the feed is polled again at `retryAt`. EDGAR makes the signal of a feed's poll and of a watch's check with `inBackground` from `@edgar/core`, so `isBackground(signal)` tells a capability that the call is background work. A service whose quota several kinds of call share can refuse those first when the quota runs low, and keep the rest for runs' steps, as the GitHub extension does.

## 4. Treat outside text as untrusted

Wrap any text from outside, such as a title, a body or a log line, with `untrusted()`. It reaches a prompt only through `fence`, which marks it as data with no authority.

## 5. Write the error catalog

```ts
import type { ErrorCatalog } from '@edgar/core';

export const errors = {
  error_status_unavailable: {
    kind: 'unavailable',
    description: 'The status page did not answer #{operation} (status #{status}).',
    fix: 'Check that the status page is up; EDGAR tries again on the next poll.',
  },
} as const satisfies ErrorCatalog;
```

Every code starts with `error_`. Name the fix a person can do. Never put a token or a URL with a password in a description.

## 6. Mount it and check it

```ts
import { defineConfig } from '@edgar/core';
import { statusPage } from './extensions/status/index';

export default defineConfig({ extensions: [statusPage()] });
```

Then run `edgar doctor <workspace>`. It loads the configuration, checks the options and variables, and builds each capability against its port.

To mount it from a preset file for `edgar init`, add a `[[workspace.mounts]]` entry. One extension can be mounted several times, each with its own id and variable renames:

```toml
[[workspace.mounts]]
id = "status-stage"
from = "./extensions/status/index.ts"
export = "statusPage"
options = { path = "/api/incidents.json" }
environment = { STATUS_TOKEN = "STATUS_TOKEN_STAGE" }
```

`edgar init` writes the import and the call into `edgar.config.ts`, and a project's `[[feeders]]` can then read `mount = "status-stage"`. `from` must stay inside the workspace. See [Preset files](../reference/cli.md#preset-files).

EDGAR resolves `@edgar/core` and the built-in extensions to its own copy. Any other package the extension imports, such as `zod`, must be installed in the workspace folder.

## 7. Test it

Test each capability in process, with a fake `fetch` that returns the answers the real service gives. Give each failure row of your table a test that makes it run.

## Add an extension to this repository

A new extension in `extensions/` follows the house rules in [AGENTS.md](../../AGENTS.md) and [CONTRIBUTING.md](../../CONTRIBUTING.md). To make it importable from a workspace, it must also be added to `packages/extensions/src/registry/builtin.ts`. Open an issue first to agree on it. Its guide, `docs/guides/<name>.md`, holds every fact about it in the same sections as the other guides, such as [GitHub](github.md). Its `README.md` stays short: what it gives, a mount snippet and a link to the guide.

## What is not built yet

A tool only reads, which it states with `reads: true`. `edgard` checks `skills` when it loads a mount, but does not offer them to agents yet. See [Extensions](../concepts/extensions.md#capability-slots).
