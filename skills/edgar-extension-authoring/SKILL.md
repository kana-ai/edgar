---
name: edgar-extension-authoring
description: 'Load to build a new EDGAR extension, add a slot to one, or add a capability slot to core. The procedure, a worked example, the tests and the lessons of real defects. Read edgar-extensions first for slot contracts. Triggers: new extension, add a vendor, new slot, new capability, connector.'
---

# Build an EDGAR extension

Reading order: 1. `edgar` → 2. `edgar-architecture` → 3. `edgar-engineering` → 4. `edgar-extensions` → **5. `edgar-extension-authoring`** → 6. `edgar-safety` → 7. `edgar-security` → 8. `edgar-debug-run`.

`edgar-extensions` is the reference: the anatomy, the context, and the contract of every slot. This skill is the procedure: the order to build in, what to test, and the mistakes that have already happened once. Keep both open. Judge in this order: correctness, then security, then data safety, then performance, then simplicity.

## When to use

- A new vendor or service: a tracker, a forge, a chat tool, a log source, a secret store, a sign-in method, a coding-agent runtime.
- A new slot on an existing extension, such as a `schedule` or an `assignees` reader.
- A new capability slot in core, which every extension may then fill.

Not for: changing one mapping row or one test (use `edgar-extensions` and `edgar-engineering`), or a change that touches no extension.

## Before you write: does it need to be an extension?

- **Yes** when it talks to something outside EDGAR, or when a workspace should choose whether to have it. That is what mounts are for.
- **No** when it is a rule of EDGAR itself (how runs are claimed, what a state means): that lives in core, the engine or contracts (`edgar-architecture`).
- **One extension per vendor.** Two services of one vendor that share a credential and a client stay one package with two slots (GitHub's feeder and forge). Two vendors are two packages, even when they do the same job.
- **One port, many providers.** If a second vendor could fill the same need, the port in core must fit both. Write the port from what EDGAR needs (`read(name, signal)`), never from one vendor's API (`accessSecretVersion(project, secret, version)`).

## Procedure

1. **Pick the slots.** Name each slot the extension fills and read its contract in `edgar-extensions`. Fill only those; leave every other slot out.
2. **Read two siblings** that fill the same slot. For a REST vendor read `extensions/github`; for a small single-slot extension read `extensions/google-cloud-secret-manager`, the worked example below.
3. **Read the vendor's documentation** for every call: its auth, error body, status codes, rate-limit headers, pagination, idempotency, and how it encodes empty values.
4. **Capture real answers.** Run each call once against a test account and save the status, the headers that matter and the body, with ids and tokens replaced by fake values. Documented examples are a start; a captured answer is the truth. Schemas written only from documentation have broken on the first live read.
5. **Lay out the package** (below), with `package.json` private and versions from the catalog.
6. **Write the error catalog** `src/error.ts`: one code per thing a caller does differently or a person fixes differently, each with a `kind`, a `description` with `#{placeholders}` and a `fix`.
7. **Write the mapping table** `src/client/mapping.ts` with core's shared builders (below), and its tests against the captured fixtures.
8. **Write the transport** `src/client/rest.ts` (or `graphql.ts`): one send, a timeout, `redirect: 'manual'`, a byte budget, the vendor's API version pinned.
9. **Write each slot test first**, against a replaying fake fetcher, watch it fail, then write the slot.
10. **Write the definition** in `src/index.ts`: name, version, strict options with a default, environment with every credential through `secret`, exact hosts, the slots.
11. **Write the README** (`edgar-extensions` lists what it covers).
12. **Register it** if it ships with EDGAR (`edgar-extensions`, "Registering a built-in"), and add it to the table in `docs/concepts/extensions.md`, the README's list of extensions and `AGENTS.md`.
13. **Write a change note** under `changes/` in plain words for people who run EDGAR.
14. **Run the gate** in `edgar-engineering` and the review list at the end of this skill.

## Layout

```text
extensions/<name>/
  package.json            "@edgar/extension-<name>", private, catalog: versions
  tsconfig.json           extends @edgar/typescript-config/base.json
  README.md
  src/
    index.ts              defineExtension and the public exports, nothing else
    error.ts              the catalog: error_<name>_*
    client/
      mapping.ts          the one mapping table and the failure builders
      rest.ts             the transport
    <slot>/               one folder per responsibility, two files or more
  tests/                  mirrors src/
    fixtures/
      replay.ts           the replaying fake fetcher
      errors/*.json       one captured answer per mapped row
```

A folder holds two or more files that belong together. A slot small enough for one file sits in a folder with its helper (`store/reader.ts` and `store/name.ts`), never loose in `src/`.

## The mapping table, with core's builders

Every failure leaves the extension as a `ProviderError` built by `@edgar/core` (`packages/core/src/errors/provider.ts`), so every extension reports the same facts the same way:

| Builder           | Use it for                                                                  | Its retry and progress                                                        |
| ----------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `providerError`   | a classified answer: one row of your table                                  | what the row says                                                             |
| `notSentError`    | a call refused before it was sent, such as a name that fails your own check | permanent, `not_sent`                                                         |
| `badAnswerError`  | an answer whose body cannot be read or has the wrong shape                  | permanent, `bad_answer`                                                       |
| `unansweredError` | no answer: a network error, a timeout, a host the egress guard refused      | refused host: permanent, `not_sent`; otherwise the retry you pass, maybe sent |

The table itself (`MappingRow`):

- Map the vendor's own code first (google.rpc `status`, a GraphQL `extensions.code`), then the HTTP status. A vendor code is more precise than a status.
- A row opts in to `temporary`; everything else is `permanent`. A call that only reads may be `temporary` when the vendor was down or rate-limited. A write that may have landed is never retried unless it is idempotent (`edgar-safety`).
- Anything not in the table falls to `error_<name>_unexpected`, `permanent`, with the status and the vendor code as parameters, never the vendor's message.
- Keep the raw vendor code on the error (`vendorCode`) and the vendor's error body in `cause`, after you removed any secret from it.
- Pass `retryAt` when the vendor said when to come back (`retryAtOf(headers, now)`).

## Worked example: a secret store

`extensions/google-cloud-secret-manager` fills one slot, `secrets`. Read it alongside this walk-through.

- **Definition** (`src/index.ts`): no options (`z.strictObject({}).default({})`); one variable, the service account key, parsed with `secret`; two exact hosts, the token endpoint and the API; and `secrets: ({ environment, fetch }) => secretManager(...)`. The definition holds no logic.
- **The name check** (`src/store/name.ts`): the secret name is checked against the vendor's own pattern before any call. A refused name is `notSentError` with `target: undefined`: the refused text is never echoed back, since it may be a secret pasted in the wrong place.
- **The transport** (`src/client/rest.ts`): one `GET`, a 15 second timeout joined with the caller's signal, `redirect: 'manual'`, and `readBounded` with a byte budget. A cut body is reported as cut, never parsed.
- **The read** (`src/store/reader.ts`): a fresh token per read, the value decoded as UTF-8 text with one trailing line ending dropped, and a `Secret` out. Neither the token nor the value is kept after the call, and neither is in any failure.
- **The contract held across providers:** every secret store answers a missing **or empty** secret as `not_found`. Google leaves an empty `data` field out of its JSON, so a payload without `data` is an empty value, and an empty value is `not_found`, exactly as the environment store answers it. A permission refusal stays `denied`, so a real access problem is never hidden as a missing secret.
- **Tests**: `tests/client/mapping.test.ts` runs every mapping row against a fixture in `tests/fixtures/errors/`. `tests/store/reader.test.ts` covers the version in the URL, line endings, refused names with nothing sent, the empty cases, a value over 64 KiB, text that is not UTF-8, a payload that is missing or not base64, a fresh token per read, a refused token exchange, and that no failure holds the value, the token or the key.

## Adding a capability slot to core

A new slot is a new promise every extension may make, so it is added in every place at once. The `schedule` slot is the model. Each place:

1. **The port**: `packages/core/src/sources/<slot>.ts` (or its own folder), an interface with a one-line JSDoc per member, every method taking an `AbortSignal` and returning a `Result` with a `ProviderError`. Export it from `packages/core/src/index.ts`.
2. **The definition type**: `ExtensionCapabilities.<slot>?` in `packages/core/src/extension/types.ts`, a builder from `CapabilityContext` to the port.
3. **The mount**: `ExtensionMount.<slot>: MountCapability<Port>` in the same file.
4. **The builder wiring**: `portsOf` in `packages/core/src/extension/define.ts`, with `slot('<slot>', definition.<slot>)`.
5. **The shape check**: a zod port in `packages/core/src/extension/checks.ts` that refuses a malformed port when the configuration loads, and the slot's name in the `capabilityProblems` list.
6. **The doctor line**: a check in `packages/doctor/src/checks/extensions.ts` that names each mount with the slot, or says none has it, and fails when one cannot be built.
7. **The caller**: where `edgard` builds and uses it (`apps/edgard/src/process/`), and the engine pass or table it needs (`edgar-architecture`, "The process model"), with a migration if it stores state (`edgar-safety`).
8. **The docs**: the slot table in `docs/concepts/extensions.md` with its own section, its contract in `edgar-extensions`, a change note, and the errors reference for any new code.
9. **The tests**: core's checks test (a malformed port is refused), the doctor test, and the caller's tests, database tests included.

When one provider per workspace makes sense (one secret store, one sign-in gate order), the rule that picks it lives once in core as a `workspace*` function, such as `workspaceSecrets`, and refuses a second provider with a catalog problem.

## Data people filter and read

- **A card's owner.** A tracker feeder sets `owner` on each `FeedItem` (a `TicketOwner`: the person's `name` and the role `assignee` or `creator`): the assignee, or the creator when nobody else is assigned, as `extensions/linear/src/issues/items.ts` does. The runs list shows it as "Assigned to" or "Created by", and filters by it (`ticketOwner` in `RunsQuery`).
- **Labels** keep the vendor's own names, since projects route items and people filter by them.
- **Filter options** (the owners, labels or repositories a list offers) come today from what runs stored. No port lets an extension supply them yet. When one is added, add it as a slot in core with the steps above; do not make the console call a vendor.
- **Lists** show 10 rows a page by default, with 10, 20 and 50 offered. A fixture, a story or a default you write uses 10.

## Tests to write

Red first: watch each one fail before the code that makes it pass.

- [ ] Every row of the mapping table, from a captured fixture, asserting `code`, `kind`, `retry` and `progress`.
- [ ] The `unexpected` fallback, with a status and a vendor code the table does not list.
- [ ] No answer: a timeout, a network error, and a host the egress guard refused (nothing sent).
- [ ] A body over the byte budget, a body that is not JSON, a body of the wrong shape.
- [ ] The empty and missing cases the port's contract names, such as `not_found` for an empty secret.
- [ ] Every input your code refuses before sending, with nothing sent and the input not echoed.
- [ ] Pagination: a page limit, a byte cap, a cursor that does not parse (starts over, no crash).
- [ ] For a write: the answer lost after send (`find` or `lookup` decides), and a conflict.
- [ ] The definition: options parse with no options, the environment refuses a missing credential, and a mount can rename a variable.
- [ ] That no failure, log line or URL holds a credential: assert on the whole error object, not one field.

## Lessons from real defects

Each one cost a fix once. Each is a rule now.

- **Never echo refused input.** A failure for a refused name, path or query sets `target: undefined` and names the rule broken, not the text. The text may be a secret pasted in the wrong field.
- **Hold a promise across every provider of a port.** If the environment store answers an empty secret `not_found`, so does every other store. Write the contract in the port's JSDoc, and test the edge cases in each provider.
- **Know how the vendor encodes empty.** JSON from protobuf APIs leaves fields at their default value out: an empty string, a zero, an empty list. A schema that requires them refuses a valid answer. Make such fields optional with the empty default, and test the answer without them.
- **Parse vendor answers loosely, your own inputs strictly.** `z.object` for a vendor's answer, so a new field the vendor adds does not fail every read; `z.strictObject` for options, configuration and API input, so a typo is caught.
- **When you widen a value, follow it everywhere.** Accepting a short commit id in one place while an output schema still demanded a full sha broke a route for good once such a value was stored. Grep every schema the value reaches.
- **Mind a credential's reach.** List what the credential can do beyond your call, and ask for the narrowest one in the README. A store that reads names from a prefix (`EDGAR_SECRET_<NAME>`) keeps unrelated variables out of reach.
- **Refuse redirects, bound bytes and time.** A followed redirect walks past the host list; an unbounded body can exhaust memory; a call with no timeout holds a worker.
- **State goes in `context.state`, not a file.** A file needs its own locking across workers and its own install step; the mount's state store is versioned and shared by every worker.
- **A periodic job is a `schedule` slot, not a host timer.** The engine runs it once per period across all workers, and `edgar doctor` names it.

## Good versus bad

A refused input:

```ts
if (url === undefined) {
  const found = problem(errors, 'error_google_secret_name_invalid');
  return err(notSent(found, { operation: 'secret.access', target: undefined }));
}
```

```ts
return err(new Error(`bad secret name: ${name}`));
```

A field the vendor may leave out:

```ts
const Accessed = z.object({ payload: z.object({ data: z.base64().default('') }) });
```

```ts
const Accessed = z.strictObject({ payload: z.strictObject({ data: z.base64() }) });
```

A port:

- Good: `read(name, signal): Promise<Result<Secret, ProviderError>>`, which an environment, Secret Manager and a vault all fit.
- Bad: `accessVersion(project, secret, version)`, which only one vendor fits, and every caller now knows that vendor.

## Review list

- [ ] The extension imports `@edgar/core` (and `@edgar/runtime` for a coding-agent runtime) and at most a sibling's exported client, never the database, the engine or the agents; it fills only the slots it names.
- [ ] Options are strict with a default; every credential goes through `secret`; hosts are exact.
- [ ] One mapping table built with core's builders, an `unexpected` fallback, raw vendor codes kept, no secret in `cause`.
- [ ] The transport sends once, with a timeout, no redirects and a byte budget.
- [ ] The port's contract holds in every edge case, the same as its other providers.
- [ ] Vendor answers are parsed loosely, and empty fields the vendor leaves out are handled.
- [ ] No refused input is echoed; no credential is in any failure, log line or URL.
- [ ] Every test in the list above exists and failed before its code.
- [ ] A new core slot is in all nine places above.
- [ ] README, docs table, change note, `AGENTS.md` and registration are updated.
- [ ] The gate in `edgar-engineering` passes.

## Output shape

The slots filled, the hosts and why, the variables, the files created, the mapping rows (code, kind, retry, progress), the tests added with a count and which failed first, the docs touched, and each gate command with its exit code. For a new core slot, list the nine places with the file changed in each.

Next: `edgar-safety`.
