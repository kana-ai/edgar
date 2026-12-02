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
| `title`       | Optional. What people call it, such as `Cloud Logging`, at most 60 characters. Runs it started show this name.  |
| `version`     | Its version.                                                                                                    |
| `options`     | A zod schema for the options the workspace passes. EDGAR checks them when the configuration loads.              |
| `environment` | A zod object for the variables it reads. Use `secret` for a token, so it never prints.                          |
| `hosts`       | The exact https hostnames it may fetch, or `*.` and a name for one label under it. At most 32, no IP addresses. |
| capabilities  | The slots below. An extension fills only the ones it needs.                                                     |

## Capability slots

From `packages/core/src/extension/types.ts`.

| Slot              | What it gives EDGAR                                                                                                                                                                                                                                                                                                                                                            | Port it must match                                                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feeder`          | Reads new work items, one page per poll; on a mount that opts in, closes one of its findings in the scanner on a person's word; on a tracker that can tell, reads who has a card, so a card a person took ends its waiting run; and, when it can, reads one card by its id or link, for `edgar run card`.                                                                      | `poll`, and optionally `silence`, `assignees` and `item`                                                                                                                                                                                                                           |
| `tracker`         | Writes comments, status, labels, a group of Edgar's own labels, the "seen" reaction and Edgar as the assignee back to a work item, reads back a write whose answer was lost, and files a card a person asked for in chat. Filing takes labels and may leave the card unassigned. It may also list the open cards of a label, which `[[investigate]]` entries need with filing. | `write`, `find`; optional `file`, `incidents`                                                                                                                                                                                                                                      |
| `forge`           | Branches, commits, pull requests and checks. Optional members give Git its sign-in for private clones, read a check's log, compare commits, read branch protection, label and edit pull requests, ask for and post reviews, and reply in a review note's thread, alone or several as one review that resolves their threads, and withdraw their own request for changes.       | `head`, `branch`, `commit`, `pull`, `findPull`, `openDraft`, `checks`, `rerun`, `ready`; optional `configuration`, `git`, `comments`, `log`, `commitOf`, `branchProtected`, `contains`, `label`, `requestReview`, `editBody`, `review`, `replyNote`, `replyNotes`, `dismissReview` |
| `notifier`        | Posts notices for people, and finds a post whose answer was lost. Its `personal` sender sends one person their own notices on its channel, `chat` or `email`, under the service name people know it by, and a chat sender looks people up by their sign-in address.                                                                                                            | `post`, `find`, `personal`                                                                                                                                                                                                                                                         |
| `channel`         | Listens for people's answers and asks in chat, and replies in a thread.                                                                                                                                                                                                                                                                                                        | `service`, `listen`, `reply`                                                                                                                                                                                                                                                       |
| `logs`            | Reads log entries, as evidence and for incidents.                                                                                                                                                                                                                                                                                                                              | `read`                                                                                                                                                                                                                                                                             |
| `releases`        | Says which commit a service runs in each environment, fleet by fleet.                                                                                                                                                                                                                                                                                                          | `running`                                                                                                                                                                                                                                                                          |
| `evidence`        | Shows what a change does before a person reviews it, such as screenshots: a markdown section for the pull request body, and files kept in the run's folder.                                                                                                                                                                                                                    | `collect`                                                                                                                                                                                                                                                                          |
| `slotEnvironment` | Gives a run a running environment, such as a dev stack, once its checkout is set up: variables for its checks and sessions, and a way to give it back.                                                                                                                                                                                                                         | `acquire`                                                                                                                                                                                                                                                                          |
| `secrets`         | Keeps the workspace's named secrets, such as a token a person saves for an extension. At most one mount provides it; every mount then reads its secrets there.                                                                                                                                                                                                                 | `provider`, `read`                                                                                                                                                                                                                                                                 |
| `authentication`  | Proves who sent an HTTP request, from its headers.                                                                                                                                                                                                                                                                                                                             | a function                                                                                                                                                                                                                                                                         |
| `membership`      | Decides whether a signed-in identity may become a member, at its first sign-in or when it claims an invitation. It never gives a role. Every mount that has one must admit.                                                                                                                                                                                                    | `admit`                                                                                                                                                                                                                                                                            |
| `schedule`        | Runs work every few minutes, such as renewing a token, on one worker of the workspace at a time.                                                                                                                                                                                                                                                                               | `everyMinutes`, `run`                                                                                                                                                                                                                                                              |
| `runtime`         | A coding-agent runtime for agent sessions.                                                                                                                                                                                                                                                                                                                                     | made with `defineRuntime` from `@edgar/runtime`                                                                                                                                                                                                                                    |
| `tools`           | Tools for agents. EDGAR names each `<mountId>__<name>` and checks its input first.                                                                                                                                                                                                                                                                                             | `name`, `description`, `input`, `run`                                                                                                                                                                                                                                              |
| `skills`          | Skill folders the extension ships.                                                                                                                                                                                                                                                                                                                                             | `name`, `path`                                                                                                                                                                                                                                                                     |
| `screens`         | Screens in the web console sidebar, at `/x/<mountId>/<id>`.                                                                                                                                                                                                                                                                                                                    | `id`, `label`, `icon`, `role`                                                                                                                                                                                                                                                      |
| `routes`          | API routes for its own screens, under `/v1/x/<mountId>/`.                                                                                                                                                                                                                                                                                                                      | `method`, `path`, `role`, `input`, `output`, `handle`                                                                                                                                                                                                                              |

Not every slot is used by `edgard` yet. Today it uses `authentication`, `membership` (see [Membership](#membership)), `feeder`, `tracker`, `forge`, `notifier` (the first mount that has one posts every notice), `channel` (the first mount that offers one listens; a builder returns nothing when its own settings leave listening off, as Slack does without `SLACK_APP_TOKEN`), `evidence` (see [Evidence](#evidence)), `slotEnvironment` (for a project whose [`[slot_environment]`](../reference/configuration.md#slot_environment) names the mount), `logs` (for `[[investigate]]` entries and log feeders), `releases` (for a project whose [`[releases]`](../reference/configuration.md#releases) names the mount: the engine asks it whether a merged fix runs yet, and which build a sighting was seen on), `secrets` (see [Secrets](#secrets)), `schedule` (see [Schedules](#schedules)) and `runtime`. It also serves `screens` and `routes` (see [Screens and routes](#screens-and-routes)). It checks `tools` and `skills` when the configuration loads, but nothing calls them yet: those are not yet built.

EDGAR checks the definition when the extension is defined, and builds each capability when the configuration loads to check it against its port. A definition that breaks a rule throws `BrokenDefinition`: that is a bug in the extension. A capability that does not match its port gives `error_capability_invalid`.

## Secrets

A workspace has one secret store, and every capability reads it as `context.secrets`. With no mount that has a `secrets` capability, the store is the host's environment, limited to variables named `EDGAR_SECRET_<NAME>`: `read('ACME_TOKEN', signal)` answers the variable `EDGAR_SECRET_ACME_TOKEN`, and never any other variable, so a mount cannot read `DATABASE_URL` or another mount's token through it. A name must be upper snake case of at most 128 characters; any other name is refused with `error_secret_name_invalid` before any lookup. With one such mount, edgard builds that mount's store and gives it to every mount; the store itself reads its own credentials from the environment. A remote store reaches whatever its own credential can read, so scope that credential to the secrets EDGAR needs. Two such mounts stop edgard at startup with `error_secret_providers_many`, and `edgar doctor` fails with the same code. `edgar doctor` names the store in use on its `secrets` line, such as `environment` or `<provider> from mount <mount>`.

`read` answers a `Secret`, or a failure with a `kind` and a `retry` state; a missing or empty secret is `not_found`. No failure holds the value. Tests of code that reads secrets can use `memorySecrets({ ... })` from `@edgar/core`.

To keep the workspace's secrets in Google Cloud Secret Manager, mount [Google Cloud Secret Manager](../guides/google-cloud-secret-manager.md).

## Membership

An `authentication` proves who sent a request; a `membership` gate decides whether that identity may become a member. edgard asks it once, when an identity signs in for the first time: with intent `join` when no invitation waits for its email, or `accept_invitation` when an Admin invited that email. An identity that is already an active member is not asked again; to remove someone, remove the member. An identity with no role anywhere is refused before the gate is asked, and no member row is written. `admit(identity, intent)` answers `ok(undefined)` to let the identity in, or a `Problem` to refuse it, and no member row is written. With several such mounts, each must admit, asked in mount order, and the first refusal is the answer. A gate that cannot decide, such as one whose provider does not answer, refuses: an outage never lets someone in. A gate never gives a role; roles come only from `edgar.toml`, which gives a person their first roles, and the database, which holds them from then on. `edgar doctor` names the mounts with a gate on its `membership` line.

## Schedules

A `schedule` is work a mount wants done every `everyMinutes` minutes, an integer from 1 to 1440. Every edgard worker runs the schedules of its mounts, and the database lets one worker at a time claim a mount whose run is due: the claim moves its next due time a period forward before the work starts, so a schedule runs about once per period however many workers there are. A new mount is due at once. `run(signal)` gets a signal that aborts after a minute, or after the period when that is shorter, and when the worker stops; it answers `ok(undefined)`, or a failure that edgard logs by its code and keeps, with the failed runs in a row, until the next run succeeds. A failed run is not retried sooner: the next run comes at the next due time. A run that throws is a bug, and stops the worker. `edgar doctor` names each mount with a schedule and its period on its `schedules` line.

## Evidence

`card.to-pr` asks every mounted `evidence` provider, in mount order, once the checks passed and the verifier let the change through, before it pushes the branch. The step may run for 25 minutes, so a provider can wait for a build or drive a browser; its signal stops the work when the step stops. `collect` gets the repository, the checkout's folder, the paths the change touched, the run's variables and a signal that stops the work. It returns a markdown section and at most 20 files, each at most 5 MiB and named by one plain file name such as `desktop-light.png`. A section holds at most 10,000 characters.

The files go to `evidence/<mountId>/` in the run's folder. Each file whose bytes are a png, jpeg or webp image also gets a public name: 32 random hex characters and its extension, never taken from the run or the file's name. In its section, a provider refers to a file as `evidence:<file name>`, such as `![desktop](evidence:desktop-light.png)`. When `edgard work` has `EDGAR_PUBLIC_URL` set, EDGAR turns each reference to an image into `<EDGAR_PUBLIC_URL>/pub/<public name>`, which `edgard serve` shows to anyone, so the forge can show the image. Otherwise, and for a file that is not an image, the reference becomes "(image kept with the run)". See [Self-hosting](../operating/self-hosting.md#6-the-identity-aware-proxy). The sections go at the top of the pull request body, after the issue it closes and the other parts of the change, before the folds, so a reviewer sees them first. The card's comment that the pull request opened says how many images it shows there, such as "It shows 2 images of the change at the top." EDGAR drops from them what it drops from all body text, such as HTML comments, run ids and internal paths, and puts mentions in code spans so nobody is pinged. A provider that fails, answers outside this contract, or whose files cannot be kept adds one line with the error code to an "Evidence" part of the "More details" fold instead. It never stops the pull request.

The run's page in the web console lists the same images on its Screenshots tab, each by its file name, through `GET /v1/runs/:runId/screenshots`, which a viewer of the run may read. The tab loads each image from `/pub/<public name>`, so the console must sit behind the same proxy as `edgard serve`, as [Self-hosting](../operating/self-hosting.md#7-the-web-console) sets it up.

`edgard` provides one itself when a project has a [`[stack]`](../reference/configuration.md#stack) with `[[stack.screenshots]]`: screenshots of the run's own dev stack, under the mount id `stack-screenshots`.

Not yet built: a run's variables are always empty, since a checkout has no environment of its own; a provider that needs a slot's variables builds them itself, as the stack screenshots do.

## Screens and routes

A screen adds a page to the web console at `/x/<mountId>/<id>`, listed at the end of the sidebar's Build group for each person whose workspace role is at least the screen's `role`. Its icon is a Hugeicons name, such as `Rocket01Icon`; a name this build does not know shows a plain square.

The extension draws nothing itself. The page asks the mount's `GET /<id>` route, with the page's query, and the route answers a screen document: a title, a line under it, a way back, buttons, then blocks top to bottom. The web console draws each block with its own parts, so every extension screen looks like the rest of the console, in light and dark and on a phone. `ScreenDocument` in `@edgar/core` is its schema:

| Block      | What it shows                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabs`     | Tabs that link within the screen, each with an optional count.                                                                                                                        |
| `toolbar`  | A search box and filter menus; each sets its name in the query, and `clear` drops them.                                                                                               |
| `notice`   | One plain line above a list, such as a warning.                                                                                                                                       |
| `table`    | Columns, each with a name a screen reader says, and rows of cells, a footer line under a row, a pager by `page` and `size` (10, 20 or 50) and the state shown when there are no rows. |
| `markdown` | Texts in markdown, as tabs when more than one, opened clamped with Show more, with their buttons.                                                                                     |
| `editor`   | Texts a person edits and saves through one route.                                                                                                                                     |
| `compare`  | Two texts side by side, with what the second adds marked.                                                                                                                             |
| `state`    | An empty, filtered, failed or denied state with its figure, in place of a page or a section.                                                                                          |
| `split`    | A main column with a rail of details and buttons beside it, under it on a phone.                                                                                                      |

A button follows a link (`?query`, `/path` or `https://`, nothing else), copies or downloads a text, opens a form in a dialog, or calls one of the mount's `POST` routes. A call with a `confirm` asks first, and a `danger` confirm draws its button red. After a call the screen reads its document again; a document with `refresh` is read again every so many seconds, for example while a text is being written.

`edgard` serves a mount's routes under `/v1/x/<mountId>/`, with the same sign-in, rate limits and body rules as its own routes. A route's `role` is the least workspace role that may call it. Its input and output are parsed against its schemas, and a mismatch answers `error_route_input_invalid` or `error_route_output_invalid`. Besides its input and the capability context, `handle` gets the request, which acts with the caller's own rights:

| Field     | Meaning                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caller`  | Who calls: their member id, name and workspace role.                                                                                                                                                                  |
| `call`    | Calls one of EDGAR's routes by name, such as `releases` or `runsCancel`, as the caller. The extension parses what it answers.                                                                                         |
| `write`   | Starts a `document.write` run that writes one text in a project with the workspace's `writer` agent, or a variant it names such as `writer-opus` (each with its own model), or finds the one its key already started. |
| `writing` | Reads a writing run the mount started: its state, its cost for an Admin, the text once written and why it failed.                                                                                                     |
| `share`   | Publishes a text at `<EDGAR_PUBLIC_URL>/pub/x/<token>`, which anyone can read; only an Operator or Admin may publish. A text that holds one of the workspace's secrets is refused.                                    |
| `unshare` | Stops a public link the mount made; its page then answers not found.                                                                                                                                                  |

A writing run's prompt holds at most `writePromptLimit` (100,000) characters, exported from `@edgar/core`; a longer one is refused with `error_write_prompt_too_long` before a run starts. A writing run shows on Runs and counts in Usage like any run, and Stop stops it.

EDGAR keeps only a hash of each link's token, so a copy of the database opens no link, and writes each new and stopped link to the audit log. A link answers not found once it is stopped, once its mount is removed from the workspace, or once its text holds a secret. The secret check looks for the exact values of the workspace's credential variables and the variables the configuration declares, each of eight characters or more; it does not find a secret that is cut, encoded or written another way, so an extension should still keep secrets out of what it publishes.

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
| `secrets`     | The workspace's one secret store. `read(name, signal)` answers a `Secret`. See [Secrets](#secrets).                                                    |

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

| Extension                                                               | Package                                        | Slots                                  | Built in        |
| ----------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------- | --------------- |
| [GitHub](../guides/github.md)                                           | `@edgar/extension-github`                      | feeder, tracker, forge                 | yes             |
| [Linear](../guides/linear.md)                                           | `@edgar/extension-linear`                      | feeder, tracker                        | yes             |
| [Slack](../guides/slack.md)                                             | `@edgar/extension-slack`                       | notifier, channel                      | yes             |
| [Email](../guides/email.md)                                             | `@edgar/extension-email`                       | notifier                               | yes             |
| [Claude Code](../guides/claude-code.md)                                 | `@edgar/extension-claude-code`                 | runtime                                | yes             |
| [Claude Agent SDK](../guides/claude-sdk.md)                             | `@edgar/extension-claude-sdk`                  | runtime                                | yes             |
| [Codex](../guides/codex.md)                                             | `@edgar/extension-codex`                       | runtime                                | yes             |
| [Google IAP](../guides/google-iap.md)                                   | `@edgar/extension-google-iap`                  | authentication                         | yes             |
| [EDGAR self](../guides/edgar-self.md)                                   | `@edgar/extension-edgar-self`                  | logs, feeder                           | yes             |
| [Aikido](../guides/aikido.md)                                           | `@edgar/extension-aikido`                      | feeder                                 | yes             |
| [Vanta](../guides/vanta.md)                                             | `@edgar/extension-vanta`                       | feeder                                 | yes             |
| [UptimeRobot](../guides/uptimerobot.md)                                 | `@edgar/extension-uptimerobot`                 | logs, feeder                           | yes             |
| [Docker](../guides/docker.md)                                           | `@edgar/extension-docker`                      | logs, feeder                           | yes             |
| [Google Cloud Logging](../guides/google-cloud-logging.md)               | `@edgar/extension-google-cloud-logging`        | logs, feeder                           | yes             |
| [Google Cloud Secret Manager](../guides/google-cloud-secret-manager.md) | `@edgar/extension-google-cloud-secret-manager` | secrets                                | yes             |
| [Workflows](../guides/workflows.md)                                     | `@edgar/extension-workflows`                   | none; `edgard` registers its workflows | no; not mounted |

"Built in" means the package is in `packages/extensions/src/registry/builtin.ts`. A workspace can import a built-in extension without installing it. Each extension's guide holds everything about it: setup, options, variables, hosts, limits and errors. Its `README.md` is the short page npm shows, with a link to the guide.

To write your own, read [Writing an extension](../guides/writing-an-extension.md). To type-check and test it in your workspace's own repository, install the SDK from npm at the version your EDGAR runs, as [Releasing](../operating/releasing.md#use-the-sdk-from-npm) shows.
