# Extensions

Everything outside EDGAR's core comes from an extension: trackers, forges, chat, coding agents, sign-in and log sources. An extension is a TypeScript package that calls `defineExtension` from `@edgar/core`. A workspace mounts it in `edgar.config.ts`.

## What an extension declares

```ts
import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';

export const linear = defineExtension({
  name: 'linear',
  version: '0.1.0',
  options: z.strictObject({ teams: z.array(z.string()).optional() }).default({}),
  environment: z.object({ LINEAR_API_KEY: secret }),
  hosts: ['api.linear.app'],
  feeder: linearFeeder,
  tracker: linearTracker,
});
```

| Field         | Meaning                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `name`        | The extension's name. It is also the default mount id.                                                          |
| `version`     | Its version.                                                                                                    |
| `options`     | A zod schema for the options the workspace passes. EDGAR checks them when the configuration loads.              |
| `environment` | A zod object for the variables it reads. Use `secret` for a token, so it never prints.                          |
| `hosts`       | The exact https hostnames it may fetch, or `*.` and a name for one label under it. At most 32, no IP addresses. |
| capabilities  | The slots below. An extension fills only the ones it needs.                                                     |

## Capability slots

From `packages/core/src/extension/types.ts`.

| Slot              | What it gives EDGAR                                                                                                                                                                                                                                                                                                                                                            | Port it must match                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `feeder`          | Reads new work items, one page per poll; on a mount that opts in, closes one of its findings in the scanner on a person's word.                                                                                                                                                                                                                                                | `poll`, and optionally `silence`                                                        |
| `tracker`         | Writes comments, status, labels, a group of Edgar's own labels, the "seen" reaction and Edgar as the assignee back to a work item, reads back a write whose answer was lost, and files a card a person asked for in chat. Filing takes labels and may leave the card unassigned. It may also list the open cards of a label, which `[[investigate]]` entries need with filing. | `write`, `find`; optional `file`, `incidents`                                           |
| `forge`           | Branches, commits, pull requests and checks.                                                                                                                                                                                                                                                                                                                                   | `head`, `branch`, `commit`, `pull`, `findPull`, `openDraft`, `checks`, `rerun`, `ready` |
| `notifier`        | Posts notices for people, and finds a post whose answer was lost.                                                                                                                                                                                                                                                                                                              | `post`, `find`                                                                          |
| `channel`         | Listens for people's answers and asks in chat, and replies in a thread.                                                                                                                                                                                                                                                                                                        | `listen`, `reply`                                                                       |
| `logs`            | Reads log entries, as evidence and for incidents.                                                                                                                                                                                                                                                                                                                              | `read`                                                                                  |
| `releases`        | Says which commit a service runs in each environment, fleet by fleet.                                                                                                                                                                                                                                                                                                          | `running`                                                                               |
| `evidence`        | Shows what a change does before a person reviews it, such as screenshots: a markdown section for the pull request body, and files kept in the run's folder.                                                                                                                                                                                                                    | `collect`                                                                               |
| `slotEnvironment` | Gives a run a running environment, such as a dev stack, once its checkout is set up: variables for its checks and sessions, and a way to give it back.                                                                                                                                                                                                                         | `acquire`                                                                               |
| `authentication`  | Proves who sent an HTTP request, from its headers.                                                                                                                                                                                                                                                                                                                             | a function                                                                              |
| `runtime`         | A coding-agent runtime for agent sessions.                                                                                                                                                                                                                                                                                                                                     | made with `defineRuntime` from `@edgar/runtime`                                         |
| `tools`           | Tools for agents. EDGAR names each `<mountId>__<name>` and checks its input first.                                                                                                                                                                                                                                                                                             | `name`, `description`, `input`, `run`                                                   |
| `skills`          | Skill folders the extension ships.                                                                                                                                                                                                                                                                                                                                             | `name`, `path`                                                                          |
| `screens`         | Screens in the web console sidebar, at `/x/<mountId>/<id>`.                                                                                                                                                                                                                                                                                                                    | `id`, `label`, `icon`, `role`                                                           |
| `routes`          | API routes for its own screens, under `/v1/x/<mountId>/`.                                                                                                                                                                                                                                                                                                                      | `method`, `path`, `role`, `input`, `output`, `handle`                                   |

Not every slot is used by `edgard` yet. Today it uses `authentication`, `feeder`, `tracker`, `forge`, `notifier` (the first mount that has one posts every notice), `evidence` (see [Evidence](#evidence)), `slotEnvironment` (for a project whose [`[slot_environment]`](../reference/configuration.md#slot_environment) names the mount), `logs` (for `[[investigate]]` entries and log feeders) and `runtime`. It checks `channel`, `releases`, `tools`, `skills`, `screens` and `routes` when the configuration loads, but nothing calls them yet: those are not yet built.

EDGAR checks the definition when the extension is defined, and builds each capability when the configuration loads to check it against its port. A definition that breaks a rule throws `BrokenDefinition`: that is a bug in the extension. A capability that does not match its port gives `error_capability_invalid`.

## Evidence

`card.to-pr` asks every mounted `evidence` provider, in mount order, once the checks passed and the verifier let the change through, before it pushes the branch. `collect` gets the repository, the checkout's folder, the paths the change touched, the run's variables and a signal that stops the work. It returns a markdown section and at most 20 files, each at most 5 MiB and named by one plain file name such as `desktop-light.png`. A section holds at most 10,000 characters.

The files go to `evidence/<mountId>/` in the run's folder. Each file whose bytes are a png, jpeg or webp image also gets a public name: 32 random hex characters and its extension, never taken from the run or the file's name. In its section, a provider refers to a file as `evidence:<file name>`, such as `![desktop](evidence:desktop-light.png)`. When `edgard work` has `EDGAR_PUBLIC_URL` set, EDGAR turns each reference to an image into `<EDGAR_PUBLIC_URL>/pub/<public name>`, which `edgard serve` shows to anyone, so the forge can show the image. Otherwise, and for a file that is not an image, the reference becomes "(image kept with the run)". See [Self-hosting](../operating/self-hosting.md#6-the-identity-aware-proxy). The sections go in a "## Evidence" part of the pull request body, after "How it was checked". EDGAR drops from them what it drops from all body text, such as HTML comments, run ids and internal paths, and puts mentions in code spans so nobody is pinged. A provider that fails, answers outside this contract, or whose files cannot be kept adds one line with the error code instead. It never stops the pull request.

Not yet built: a run's variables are always empty, since a checkout has no environment of its own yet. The step has the short time limit of an outside call, so a provider cannot run a build or a browser yet. No extension that ships with EDGAR provides evidence yet.

## What a capability gets

Each capability builder gets a context:

| Field         | Meaning                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mountId`     | The mount's id.                                                                                                                                        |
| `options`     | The checked options.                                                                                                                                   |
| `environment` | The checked variables.                                                                                                                                 |
| `fetch`       | A fetcher that allows only https to the declared `hosts`. It never follows a redirect. Any other URL throws `FetchRefused`.                            |
| `connect`     | Opens a websocket, only `wss` to a declared host.                                                                                                      |
| `state`       | A small key-value store of the mount's own, with versions.                                                                                             |
| `log`         | A logger that takes only plain values, so it cannot print a secret.                                                                                    |
| `failures`    | EDGAR's own failed runs as log lines. `edgard` gives them only to an `edgar-self` mount; any other mount reads `error_extension_failures_unavailable`. |

## Mounting

```ts
import { defineConfig } from '@edgar/core';
import { github } from '@edgar/extension-github';

export default defineConfig({
  extensions: [
    github({ repos: ['acme/api'] }),
    github(
      { repos: ['acme/oss'] },
      { id: 'oss', environment: { GITHUB_TOKEN: 'OSS_GITHUB_TOKEN' } },
    ),
  ],
});
```

The same extension can be mounted twice with different ids. A project's `[[feeders]]` names a mount by its id. See [Configuration](../reference/configuration.md#edgarconfigts).

## Extensions that ship with EDGAR

| Extension                                                 | Package                                 | Slots                  | Built in |
| --------------------------------------------------------- | --------------------------------------- | ---------------------- | -------- |
| [GitHub](../guides/github.md)                             | `@edgar/extension-github`               | feeder, tracker, forge | yes      |
| [Linear](../guides/linear.md)                             | `@edgar/extension-linear`               | feeder, tracker        | yes      |
| [Slack](../guides/slack.md)                               | `@edgar/extension-slack`                | notifier, channel      | yes      |
| [Email](../guides/email.md)                               | `@edgar/extension-email`                | notifier               | yes      |
| [Claude Code](../guides/claude-code.md)                   | `@edgar/extension-claude-code`          | runtime                | yes      |
| [Claude Agent SDK](../guides/claude-sdk.md)               | `@edgar/extension-claude-sdk`           | runtime                | yes      |
| [Codex](../guides/codex.md)                               | `@edgar/extension-codex`                | runtime                | yes      |
| [Google IAP](../guides/google-iap.md)                     | `@edgar/extension-google-iap`           | authentication         | yes      |
| [EDGAR self](../guides/edgar-self.md)                     | `@edgar/extension-edgar-self`           | logs, feeder           | yes      |
| [Aikido](../guides/aikido.md)                             | `@edgar/extension-aikido`               | feeder                 | yes      |
| [Vanta](../guides/vanta.md)                               | `@edgar/extension-vanta`                | feeder                 | yes      |
| [UptimeRobot](../guides/uptimerobot.md)                   | `@edgar/extension-uptimerobot`          | logs, feeder           | yes      |
| [Docker](../guides/docker.md)                             | `@edgar/extension-docker`               | logs, feeder           | yes      |
| [Google Cloud Logging](../guides/google-cloud-logging.md) | `@edgar/extension-google-cloud-logging` | logs, feeder           | yes      |

"Built in" means the package is in `packages/extensions/src/registry/builtin.ts`. A workspace can import a built-in extension without installing it.

To write your own, read [Writing an extension](../guides/writing-an-extension.md). To type-check and test it in your workspace's own repository, install the SDK from the release your EDGAR runs, as [Releasing](../operating/releasing.md#use-the-sdk-from-a-release) shows.
