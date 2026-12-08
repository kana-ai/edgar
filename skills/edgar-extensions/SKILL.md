---
name: edgar-extensions
description: "Load when you write, change or review an EDGAR extension under extensions/: options, environment and secrets, hosts, the context, each slot's port contract (feeder, tracker, forge, notifier, channel, logs, authentication, runtime, tools, routes), mapping tables, fixtures, README and registration."
---

# EDGAR extensions

Reading order: 1. `edgar` → 2. `edgar-architecture` → 3. `edgar-engineering` → **4. `edgar-extensions`** → 5. `edgar-extension-authoring` → 6. `edgar-safety` → 7. `edgar-security` → 8. `edgar-debug-run`. Readers who only run EDGAR start at `edgar-quickstart`.

Everything outside EDGAR's core comes from an extension: trackers, forges, chat, log sources, sign-in and coding-agent runtimes. An extension is a TypeScript package that calls `defineExtension` from `@edgar/core`, and a workspace mounts it in `edgar.config.ts`.

This skill is the reference. To build a new extension or a new slot step by step, with the test list and the lessons real defects taught, follow `edgar-extension-authoring`.

Judge in this order: correctness, then security, then data safety, then performance, then simplicity. Egress, secrets and the rules an extension must never break are in `edgar-security`; read them first. The mapping-table rules and test rules are in `edgar-engineering`. Delivery and crash rules for writes are in `edgar-safety`.

## When to use

- Adding an extension, or a slot, tool, route or screen to one.
- Changing how an extension calls its vendor, maps its errors or pages its data.
- Reviewing any change under `extensions/` or `packages/extensions/`.

## Procedure

1. **Read two siblings first:** `extensions/github` (REST, feeder, tracker, forge) and `extensions/linear` (GraphQL, feeder, tracker). For chat read `extensions/slack`; for logs read `extensions/docker` and `extensions/google-cloud-logging`.
2. **Read the vendor's documentation** for every call you make: its error shapes, rate limit headers, pagination and idempotency.
3. **Write the error catalog** (`src/error.ts`) and the mapping table (`src/client/mapping.ts`) before any slot.
4. **Save fixtures** of the documented responses you map, with fake values, under `tests/fixtures/`.
5. **Write each slot's tests first,** against a replaying fake fetcher, then the slot.
6. **Write the guide and the README** (below).
7. **Register it** if it ships with EDGAR (below).
8. **Run the review list** at the end of this skill, and the checks in `edgar-engineering`.

## Anatomy

```text
extensions/<name>/
  package.json        private, "@edgar/extension-<name>", catalog: versions
  tsconfig.json       extends @edgar/typescript-config/base.json
  README.md
  src/
    index.ts          defineExtension and the public exports
    error.ts          the error catalog, codes error_<name>_*
    client/           mapping.ts and the transport (rest.ts or graphql.ts)
    <slot folders>    such as feeder/, tracker/, forge/, notifier/, channel/, logs/, releases/
  tests/              mirrors src/, with fixtures/
```

The definition (`packages/core/src/extension/types.ts`):

- `name` and `version`. The name is also the default mount id.
- `options`: a zod schema the workspace's options must pass. Use `z.strictObject` and `.default({})` or `.prefault({})`, so a mount with no options works.
- `environment`: a `z.object` of the variables it reads. Parse each token with `secret` (`z.string().max(500).pipe(secret)` in `extensions/github/src/client/token.ts`).
- `hosts`: the exact https hostnames it may fetch, or `*.` and a name for one label. At most 32, no IP addresses.
- The slots it fills, and nothing else.

`defineExtension` checks hosts, tools, skills, screens and routes at once and throws `BrokenDefinition` when one breaks a rule (`packages/core/src/extension/checks.ts`): that is a bug in the extension.

## Mounting and variable names

```ts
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

- The second argument names the mount (`id`) and maps each of the extension's variables to the name the host reads it under (`MountArgument`). A map entry must name a declared variable, and its new name must be upper snake case (`variableMapReasons` in `packages/core/src/extension/define.ts`).
- A project's `[[feeders]]` names a mount by its id.
- Options and variables are parsed when the configuration loads. A problem names the variable as the host reads it, never its value.

## The context

Each capability builder gets a `CapabilityContext`:

- `mountId`, the parsed `options` and the parsed `environment`.
- `fetch`: `guardedFetch` over the declared hosts. It throws `FetchRefused` for any other URL, and never follows a redirect.
- `connect`: opens a websocket, only `wss` to a declared host; a refusal is `error_extension_socket_refused`.
- `state`: the mount's own key-value store. `read(key)` returns the value and its version; `write(key, value, expectedVersion)` replaces it only at that version (`null` for a new key). edgard keeps it in its database, up to 1 MiB of JSON per value under a key of 1 to 200 characters; a write at a stale version answers `error_extension_state_conflict`, and a value that is not JSON or too large `error_extension_state_invalid`. Outside edgard every call answers `error_extension_state_unavailable`.
- `log`: `info`, `warn` and `error` with plain values only, so it cannot print a `Secret`. edgard writes each line to its own log, at its level.
- `projects`: the repositories the workspace's projects work on, each as `{ project, repository, forge }`, with `forge` the mount the project file names for it or undefined; empty outside edgard. A tool that reaches repositories keeps to these, as the GitHub code search does.
- `secrets`: the workspace's one `SecretStore` (`packages/core/src/secrets/store.ts`). `read(name, signal)` answers a `Secret`, or a `ProviderError` whose `kind` and `retry` you branch on; missing or empty is `not_found`. It is the host environment, limited to `EDGAR_SECRET_<NAME>` variables with upper snake names (any other name is `error_secret_name_invalid`), unless one mount has a `secrets` capability; two such mounts stop edgard with `error_secret_providers_many` (`workspaceSecrets` in `packages/core/src/secrets/workspace.ts` picks the store). A remote store reaches what its own credential can read, so the operator scopes that credential. Outside edgard it is the environment. Test with `memorySecrets`.

A capability is built once per host context. A builder that throws becomes `error_capability_invalid`. The configuration check that `edgar doctor` runs builds each capability and checks it against its port (`capabilityProblems`, called from `packages/configuration/src/extensions/check.ts`).

## Slot contracts

Every port method takes an `AbortSignal` and returns a `Result` whose error is a `ProviderError`. Honour the signal; never throw for an expected failure.

**feeder** (`packages/core/src/sources/feeder.ts`): `poll(position, signal)` returns one `PollPage`: `items`, the `next` position, and `complete` when caught up. Set `machine: true` when a machine writes every item the feeder reads, such as a log incident or a security alert, so a feeder entry may set `trust = "team"`. Where people signed in to a product write items, give their author ids their own start, such as `user:`, and never use it for visitors or unknown people: a feeder entry may name that start in `team_authors`. An optional `item(reference, signal)` reads one card by its id or link, as a person names it, or answers undefined, so an Admin can start a run without waiting for the next poll. An optional `silence(silence, signal)` closes one of the feeder's findings in the scanner on a person's word: give it only on a mount that opts in with its own option, such as GitHub's `upstream`; close only `silence.upstreamId`, after reading it; succeed with nothing to do when it is already closed, and refuse one that changed after `silence.decidedAt`, as `extensions/github/src/feeder/dismiss.ts` does. List in `closesOnProof` the reasons the scanner takes a close EDGAR decides itself on proof it checked in the code, such as `['inaccurate', 'unused']`; leave it out where only a person may close, as Vanta does. A scanner feeder sets each item's `fixable` when it knows whether a fixed version exists, since EDGAR never closes a finding that has one, and `places`, the repository paths the finding names, since EDGAR's own close must quote code in one of them; an item whose close in the scanner would reach further than its own places, such as a whole group, sets none. A feeder with `silence` also sets each item's `findings` to the stable keys of what it holds, the same for a newer record of the same finding (for a Dependabot alert, its repository, advisory and manifest), so EDGAR closes the newer record again instead of starting a run; leave `findings` out when the item may not hold every finding, as Vanta does when it read only part of a test's failing resources. A scanner feeder whose items ask to move a dependency sets `targets`, one `fixTarget(place, ecosystem, package)` from `@edgar/core` per package, with the ecosystem in Dependabot's words; it gives all of an item's targets or none, and none when it cannot tell a package's ecosystem. An optional `assignees(ids, signal)` on a tracker's feeder reads who each card is assigned to now (EDGAR's own account, a person, or nobody) and leaves out a card it cannot find; EDGAR asks it about the card of every run that has not ended, before each write to a run's own card and before a retry, and ends the run, skips the write or refuses the retry when the card is no longer EDGAR's: a person or nobody holds it and no run of the same retry chain handed it to them, or it is not found. See `extensions/linear/src/issues/assignees.ts`.

- The position is opaque, at most 16384 characters, written and read only by this extension. Read it with `savedPosition(schema, position, fresh)` from `@edgar/core`: a position that does not parse starts the feed over like a fresh one (a null position), never an error and never a crash.
- Each `FeedItem` has a stable `upstreamId`, a `version` that changes when the item changes, the `author` by a stable id (and email only when the vendor verifies it), `title` and `body` through `untrusted()`, `labels`, `url` and `state`. When several projects read one mount, the engine polls it once per interval and routes each item to one project by its `labels` and text (`packages/engine/src/feeds/routes.ts`), so keep labels as the vendor names them.
- A `FeedComment` sets `adopt` when it asks EDGAR's own account to take a card not yet assigned to it. The engine then owes an `assignee` write to the same mount, for a team member's comment only.
- A log source becomes a feeder through `incidentFeeder` (`packages/core/src/logs/incidents.ts`), as Docker and Google Cloud Logging do. Give it `name`, the source's name as people know it, such as `Cloud Logging`: it starts each incident's title. A title names things, never an id, a fingerprint or a placeholder.

**tracker** (`sources/tracker.ts`): `write(owed, signal)` sets one slot (`comment:<name>`, `status`, `labels`, `labels:<group>`, which sets one group of EDGAR's own labels and leaves every other label alone, `reaction:seen` or `assignee`, whose desired value `self` means EDGAR's own account) to its desired value and returns the `remoteId`. A `status` from a feeder's `statuses` is a JSON object `{"state": ..., "ahead": [...]}`: move the card to `state` only when it is not completed, canceled, already there or in an `ahead` state, as `extensions/linear/src/issues/write.ts` does. `find(owed, signal)` answers `present` or `absent` for a write whose answer was lost. A comment carries `marker(owed.operationId)`, and `find` counts only markers on comments written by EDGAR's own account. An optional `file` files a card once per request key, assigned to EDGAR's own account unless the request says not to; an optional `incidents` lists the open cards that wear a label, one capped page at a time.

**forge** (`sources/forge.ts`): `head`, `branch`, `commit`, `pull`, `findPull`, `open`, `checks`, `rerun` and `ready`, and optionally `configuration`, `git` (the host, user name and a token asked for at each fetch, which Git uses for private clones; edgard takes the first mounted forge that offers one), `comments`, `log`, `evidence` (what CI reported on exactly one commit, one entry per check name: its verdict, its own report, its annotations, the end of its test job's log and `definedBy`, the path prefixes in the repository whose files define the check, each bounded by the forge and untrusted), `commitOf`, `branchProtected`, `contains`, `hasCommit`, `fileText`, `label`, `requestReview`, `editBody`, `review`, `replyNote` and `replyNotes`, which replies in several notes' threads as one review where the forge can and resolves them, and `dismissReview`, which withdraws Edgar's own request for changes and never approves. A branch that already points at the commit is success; a commit refuses a moved head as a conflict; a pull request is merged only when the forge says so, and only then carries its `mergeCommit`; `contains` says whether a commit holds another, itself included; `hasCommit` gives the full id of a commit a repository holds, named by a full or short id, and undefined only when the forge answers that it does not hold it, never for a repository it cannot see; `fileText` reads a file of at most 1 MiB on the default branch, undefined for a missing path, a folder or a larger file; `open` opens a pull request ready for review, never a draft; a check with no conclusion is `pending` and one the forge could not report is `unavailable`, never `passed`. There is no merge method.

**notifier** (`sources/notifier.ts`): `post(delivery, signal)` posts one `Notice` and returns its `thread`; `find(delivery, signal)` returns the thread, or `absent`, counting only EDGAR's own posts that carry the operation id. Handle every `Notice` kind with an exhaustive switch. The engine never hands `post` a reply to one person's own request, such as a finished run's `ended`: only the `personal` sender gets it. A `review_done` may carry the `thread` of its pull request's announcement; post it there.

**channel** (`sources/chat.ts`): `listen(handler, signal, connected, live)` hears answers, approvals and messages until the signal aborts, reconnects by itself, calls `connected` each time a connection is up, and ends early only on a failure a retry cannot fix. The handler must not reject. A channel that reminds people about questions it posted asks `live` first: it returns each question that can still take an answer, the one its run asks at that wait now, and whether the run waits on a person at this moment. An id it leaves out is closed for good. When it cannot tell, it returns an error: then remind nobody and forget nothing. Free text is `UntrustedText`, and each `ChatActor` carries `trust`. A message's text comes without the chat's own markup for a mention of a user, so the engine never parses a vendor's markup.

**logs** (`packages/core/src/logs/entry.ts`): `read(query)` returns a `LogPage`: `entries`, a `cursor` (opaque, at most 1024 characters), `gaps`, `bytes` and `complete`. Honour `limit`, `maxBytes` and the signal; never take more than `readBytes` in one read; report every skipped part as a `Gap` with a `GapReason`. Entry text is `UntrustedText`.

**releases** (`sources/releases.ts`): `running(target, signal)` answers what a service runs in one environment: `placed` with each fleet's `commit` and `deployedAt`, `empty` when the provider knows the service but nothing runs there, or `absent` when it does not know it. A provider that cannot tell returns a failure, never `empty`, so EDGAR never takes "cannot tell" for "not deployed".

**evidence** (`sources/evidence.ts`): `collect(request)` shows what a change does before a person reviews it, such as screenshots, as a section of the pull request body. A failure, a throw or a provider out of its share of the 20 minutes leaves a note at the top of the body and never stops the pull request. It is asked before the verifier, which hears how many files there are and none of the section's words, and may be asked again in the same run, after a CI fix, a catch-up or a revision was pushed. An optional `draws({ checkout, paths })` tells whether a change to those paths can change what the provider shows; when a later push touches none of them, the evidence taken before stays and the provider is not asked again. Stop the work when `request.signal` fires. `request.settings` is what the project sets under `[extensions.<mount>]`: declare its schema as `project` in `defineExtension`, with a default for every key, and parse it again in `collect`. An extension cannot start processes itself: `request.sandbox.run(program, signal)` (`sources/sandbox.ts`) runs its program on a clean copy of the base commit or of the change, with the registries or no network, and gives back the plain files it left in `EDGAR_OUTPUT`. The project's code runs beside it there, so check what those files hold. `extensions/screenshots` is the one to copy: its program is in `src/program`, run by Node as it is written, and a macro in `src/source` carries it into a compiled EDGAR. Ship a `package.json` with it, since the project's own would decide what its files are.

**slotEnvironment** (`sources/environment.ts`): `acquire({ project, runId, checkout, signal })` gives one run a running environment, such as a dev stack, and answers its `variables` (upper snake names, one-line values) and a `release()` that gives it back. EDGAR calls it once the run's checkout is set up, and again for the same run after a restart, so hand back the run's lease when you hold one; `release` may be called once per lease and must be safe to repeat. An extension cannot start processes itself; the variables must point at services on loopback.

**secrets** (`secrets/store.ts`): `provider` names the store for the doctor and logs; `read(name, signal)` answers the current value as a `Secret`. A missing secret is `not_found`, and no failure, log line or URL ever holds the value. The provider mount itself gets the environment store as its own `secrets`, so it reads its credentials from the host.

**authentication**: a function from request headers to `Result<VerifiedIdentity, Problem>`. Declare its `hosts`; with none it keeps the host's unguarded fetcher.

**membership** (`membership/gate.ts`): `admit(identity, intent)` lets a verified identity become a member, or refuses it with a `Problem`. edgard asks it only at a first sign-in, with intent `join` or `accept_invitation`, never for an active member. Every mounted gate must admit, in mount order (`workspaceMembership` in `packages/core/src/membership/workspace.ts`). Refuse when you cannot decide, such as on a provider outage. A gate never gives a role.

**schedule** (`sources/schedule.ts`): `everyMinutes` (an integer from 1 to 1440) and `run(signal)`. One worker of the workspace runs a due schedule at a time, and the next run comes a period later whatever the outcome. Honour the signal: it aborts after a minute, or the period when shorter, and on stop. Return a failure, never throw: a failure is logged by its code and kept until a run succeeds; a throw stops the worker.

**runtime**: a coding-agent adapter made with `defineRuntime` (`packages/runtime/src/port/adapter.ts`), as `extensions/claude-code`, `claude-sdk` and `codex` do. It names the model providers its sessions call in `providers`, each made with `defineProvider` (`packages/runtime/src/port/provider.ts`) in its own extension, as `extensions/anthropic` and `openai` are: the upstream host, the proxy path and the clients' base path, the variables a session's client reads and the workspace variables that hold credentials, the fold that reads an answer's usage, the calls its clients may make with each body's schema, `outgoing`, which signs an admitted request and names its URL and the headers it adds, `probe`, the smallest call that tests a credential, `name`: how people write the provider's name, `labels`: what a person's API key and subscription of that provider are called in notices and Settings; `limits`: whether a limit holds per model, and how to read a reset time from the provider's own headers when an answer has no `retry-after`; when its subscriptions are renewable logins, `logins`: how to read a login file, what it signs with, which secrets it holds, and how to renew it; and, when a small model of it can judge a session's tool calls, `judge`: the model, the call that asks it, and how to read its answer. EDGAR asks the first mounted provider that has one. `aliases` maps the short model names agents may use, such as `sonnet`, to model ids. edgard serves the providers of the mounted runtimes, one per id, and knows no provider of its own. A runtime names the fixed variables its sessions get in `environment`, under EDGAR's own, and the repository guidance files its program reads itself in `capabilities.guidance`, which EDGAR then does not give again. A runtime that runs a program from the session PATH names it in `binary`, which `edgar doctor` runs with `--version`.

**tools**, **routes**, **skills**, **screens** (`packages/core/src/extension/capabilities.ts`):

- A tool has a snake_case `name` (at most 48), a `description`, `reads: true`, a strict `input` schema and `run(input, context, call)`. It only reads, and takes no URL or host from its caller, since an agent chooses the input. Honour `call.signal`: it aborts when the call is cancelled or after 20 seconds. The host runs it on the session's desk (`packages/runtime/src/admission/desk.ts`), which parses the input, refuses one that holds a secret, allows 30 calls each time a session is opened, and redacts, clips at 32 KB and fences what the tool answers. An agent calls it as `<mountId>__<name>` once its `AGENT.md` and a mode name it, on a runtime with `mountedTools`. Its input schema must have a JSON schema, or the worker does not start.
- A route has a `method` (GET or POST), a `path` of `/noun` or `/:nameId` segments, a least `role`, strict `input`, an `output` schema and `handle`. edgard mounts it under the mount's `x/<mountId>/` prefix, parses its input, and parses its output before answering.
- A skill is `{ name, path }`, a folder relative to the package. A screen is `{ id, label, icon, role }`, with a Hugeicons icon name ending in `Icon`.

## Mapping tables and fixtures

- One table per vendor in `src/client/mapping.ts`, with the rules in `edgar-engineering` (Provider wrappers). Copy the shape of `githubFailure`, `unanswered`, `badAnswer` and `notSent`.
- The transport sends each call once, with a timeout, `redirect: 'manual'`, a pinned API version header where the vendor has one, and a byte cap on the body (`rest` and `boundedText` in `extensions/github/src/client/rest.ts`). A 3xx maps to a `redirected` row; a `FetchRefused` maps to `not_sent`.
- Fixtures are the vendor's documented response shapes (status, headers and body) for each row you map, saved under `tests/fixtures/` with fake ids and tokens, and replayed by a fake fetcher (`tests/fixtures/replay.ts`).
- Test every row, the `unexpected` fallback, a timeout, a body over the cap, and a refused host.

## Guide and README

Each extension has one guide, `docs/guides/<name>.md`, that holds every fact about it, as `docs/guides/docker.md` does. It uses these sections, in this order, and says "None." in one that has nothing:

1. `## What it does`: what it gives EDGAR, and which slots it fills.
2. `## Before you start`: accounts, scopes and permissions, and a link to the vendor's page for making the token or app, never a real value.
3. `## Set it up`: numbered steps, the mount in `edgar.config.ts` and the project file lines.
4. `## Options`: every option from the factory's schema, with its type, default, allowed values and what it does.
5. `## Environment variables`: every variable, whether it is required, and that a mount can rename it.
6. `## Hosts it reaches`: every host, and why.
7. `## What it writes back`: left out for a read-only extension.
8. `## Limits`: pages, byte caps, rate limits, what it never does, and what is not yet built.
9. `## Errors`: one row per code in `src/error.ts`, with when and the fix, and a link to `docs/reference/errors.md`.
10. `## Troubleshooting`: what a person sees, and what to do.

Its `README.md` is the short page npm shows: a title, one paragraph on what it gives, a minimal mount snippet, and a link to the guide as `https://github.com/kana-ai/edgar/blob/main/docs/guides/<name>.md`, so the link works on npm. No options, variables or limits in the README: they live in the guide only.

## Registering a built-in

A workspace can import a built-in extension without installing it. To ship one:

1. Add `"@edgar/extension-<name>": "workspace:*"` to `packages/extensions/package.json`.
2. In `packages/extensions/src/registry/builtin.ts`, add the name to `builtInNames` and an entry `{ importFrom, exportName, definition }` to `builtInExtensions`. The `satisfies Record<BuiltInName, BuiltInExtension>` makes the compiler refuse a missing entry.
3. Decide whether `edgar init --preset starter` mounts it: `optIn` in `packages/generator/src/presets/starter.ts` lists the built-ins it leaves out.
4. Run `bun install` at the root, and update the table in `docs/concepts/extensions.md`.

## Good versus bad

A slot that reads outside text:

```ts
title: untrusted(issue.title),
body: untrusted(issue.body ?? ''),
```

```ts
title: issue.title,
body: issue.body,
```

A position:

```ts
const at = savedPosition(Position, position, { turn: 0, repos: [] });
```

```ts
const position = JSON.parse(raw) as Position;
```

A paged read:

- Good: stop at the page limit or the byte cap, return `complete: false` with the next position, and name any skipped part as a gap.
- Bad: loop until the vendor says there is no next page, holding every page in memory.

## Review list

- [ ] The definition declares only the slots it fills, a strict options schema with a default, and every token through `secret`.
- [ ] Every host is declared, exact or one label under `*.`, and nothing reaches the network but `context.fetch` and `context.connect`.
- [ ] No `process.env`, child process, `eval` or computed `import()`, outside a program for the sandbox.
- [ ] Each port method honours its signal, returns a `ProviderError`, and follows its contract above.
- [ ] Outside text is `untrusted()` from the moment it is read.
- [ ] One mapping table with an `unexpected` fallback; only listed rows are `temporary`; a write that may have landed is not retried.
- [ ] Every mapped row, the fallback, a timeout, a body over the cap and a refused host have tests with documented fixtures.
- [ ] Positions and cursors are opaque, bounded and parsed back with a catalog problem on failure.
- [ ] No refused input is echoed in a failure, and vendor answers are parsed with `z.object`, with fields the vendor leaves out when empty handled.
- [ ] The port's contract holds in every edge case, the same as the port's other providers (an empty secret is `not_found` in every store).
- [ ] The guide in `docs/guides/<name>.md` has every section, every option, variable, host and error code; the README is short and links to it.
- [ ] A built-in is registered in `builtin.ts` and `packages/extensions/package.json`.

## Output shape

For a new or changed extension: the slots it fills, its hosts, its variables, the files created or changed, the rows of its mapping table, the tests added (count), and each check with its exact command and pass or fail. For a review: findings in the `edgar-engineering` review shape, with security findings in the `edgar-security` shape.

Next: `edgar-extension-authoring`.
