---
name: edgar-engineering
description: 'Load before you write or review TypeScript in the EDGAR repository: house rules, Result values and error catalogs, provider wrappers, tests, database queries and performance, and the checks to run per package. Triggers: implement, fix, refactor, review, test, query, slow, index, lint, tsrs.'
---

# EDGAR engineering

Reading order: 1. `edgar` → 2. `edgar-architecture` → **3. `edgar-engineering`** → 4. `edgar-extensions` → 5. `edgar-extension-authoring` → 6. `edgar-safety` → 7. `edgar-security` → 8. `edgar-debug-run`. Readers who only run EDGAR start at `edgar-quickstart`.

How code is written, tested and checked in this repository. Judge in this order: correctness, then security, then data safety, then performance, then simplicity. Trust and secrets are in `edgar-security`. Migrations, outward writes and prompts are in `edgar-safety`. Extension anatomy is in `edgar-extensions`.

## When to use

- Before you write or change any `.ts` file under `apps/`, `packages/` or `extensions/`.
- Before you review a change for quality, tests or speed.
- When a query, a list or an endpoint is slow, or a test is flaky.

## Procedure

1. **Read the code around the change first:** the package's `src/error.ts`, its sibling files, and the patterns the change should copy. For failures read `packages/core/src/result/`; for providers read `extensions/github/src/client/` and `extensions/linear/src/client/`.
2. **List every place the change must reach:** callers, exports in the package's `src/index.ts`, the error catalog, tests, fixtures and docs.
3. **Write the failing test first** in the package's `tests/` folder, run it, and see it fail for the reason you expect.
4. **Write the smallest code that makes it pass,** in the shape of its siblings.
5. **Run the checks for each package you touched** and for its direct dependents (table below).
6. **Review your own diff** against the checks at the end of this skill.

## House rules

Layout and names:

- Folders by responsibility, at least two files per folder, one entry file (`src/index.ts`), no loose files, and no `utils` folder.
- One-word file names that never repeat their folder's name, such as `client/mapping.ts`, never `client/client-mapping.ts`.
- Full words: `configuration`, `environment`, `database`, never `cfg`, `env` or `db`.
- A package imports another only through its declared entries (oxlint `no-restricted-imports` refuses `@edgar/<name>/src`). No import cycles (`import/no-cycle`).
- Only the registry in `packages/extensions` imports a named extension. The same lint rule refuses `@edgar/extension-<name>` anywhere else, except in the files and extensions its allowed list in `.oxlintrc.json` names: today's server files that import the workflows extension, the CLI's guard command, and each extension that declares another in its `package.json`. The list only shrinks.
- A function stays within 50 lines. oxlint enforces 52 with `max-lines-per-function` in the `src` folders `.oxlintrc.json` lists: `apps/cli`, `apps/edgard`, every extension, and every package except `contracts` and `ui`.

Types:

- No `as` except `as const`, no `!` non-null assertion, no `any`. oxlint denies `no-unsafe-*`, `no-unsafe-type-assertion`, `no-non-null-assertion` and `no-explicit-any`.
- Never turn a check off: no `@ts-*` comment, no lint-disable comment, and no `|| true` on a command.
- Prefer `readonly` fields, `readonly T[]` and `const`. A table is `satisfies Record<Union, T>`, as `leastRole` in `packages/access/src/scope/authorize.ts` is.
- The compiler settings live in `tools/typescript-config/base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, `noUnusedLocals`, `erasableSyntaxOnly`, `verbatimModuleSyntax`. So no enums, no namespaces and no parameter properties.

Comments:

- No `//` comments anywhere, tests included.
- Every exported function has a JSDoc: one line, then `@param` for each parameter and `@returns`. Exported types and constants get a one-line JSDoc.
- A known limit goes in the JSDoc as `shortcut: <the limit>, <when to upgrade>`, as `createLimiter` in `apps/edgard/src/http/rate.ts` shows.
- Plain, simple English. No names of people, companies, hosts or tickets.

## Failures: values and throws

- **Expected failures are values.** Return `Result<T, Problem>` with `ok` and `err` from `@edgar/core` (`packages/core/src/result/value.ts`). Validation, not found, conflict, refused by a vendor: all values.
- **Bugs throw.** A broken invariant throws an `Error`. After an uncaught exception, edgard logs and exits (`edgar-safety` has the recovery story). Never catch a bug and carry on.
- **One catalog per package.** Each problem comes from the package's `src/error.ts`: a code `error_<snake_case>`, a `kind`, a `description` with `#{placeholder}` values, and a `fix`. Build it with `problem(errors, code, params)`; the compiler checks that every placeholder gets a value (`packages/core/src/result/problem.ts`). Placeholders hold names and paths, never secrets or whole vendor messages.
- **Kinds are what a caller does about it:** `invalid`, `rejected`, `unauthenticated`, `denied`, `not_found`, `conflict`, `rate_limited`, `unavailable`, `internal`. Add a new code only when a named caller branches on it, or a person needs a different fix.
- **try and catch live in two functions only:** `fromThrowing` and `fromPromise` (`packages/core/src/result/capture.ts`). Keep only the call that may throw inside them.
- **Never drop a returned Result.** A bare `f();` or `await f();` on a function that returns a `Result` is a bug no tool catches; check for it in review. `no-floating-promises` catches the unawaited promise only.
- **Mutators return nothing.** A function that changes state returns `void` or `Promise<void>`, so a returned value always means "use me".
- **End each switch on a union** with `default: x satisfies never; throw new Error('unreachable');`, as `startRole` in `apps/edgard/src/process/roles.ts` does. oxlint runs `switch-exhaustiveness-check`.

## Provider wrappers

Each outside service is wrapped once, behind one mapping table (`extensions/github/src/client/mapping.ts` is the model; the file layout is in `edgar-extensions`):

- Each row maps a status or a vendor code to a catalog code, a retry state and how far the request got (`MappingRow` in `packages/core/src/errors/provider.ts`).
- Retry is `permanent`, `temporary` or `exhausted`. A row opts in to `temporary`; anything not listed falls to a named `error_<vendor>_unexpected` code that is `permanent`.
- Progress is `not_sent`, `sent_without_answer`, `bad_answer` or `refused`. A write that may have reached the server stays `temporary` only when the vendor refused it.
- A `ProviderError` keeps the raw `vendorCode`, the `provider`, `operation` and `target`, and the original in `cause`, with no secret in any of them.
- Callers match on `code` or `kind`, never on message text. Matching a vendor's words is allowed only inside the table, when the vendor gives no code, and is tested with captured messages (`conflictMessages` in the GitHub table).
- Test the table with real documented response shapes as fixtures (`extensions/github/tests/client/mapping.test.ts`).

## Boundaries and resources

- **Parse external input once, at the boundary,** with a strict schema (`z.strictObject`). Inside, trust the types.
- **Brand a value that has an invariant** or a confusable sibling with `branded` (`packages/core/src/ids/brand.ts`); the schema is its only constructor. A brand does not survive JSON, so parse again on the way back in.
- **Clean up in `finally` or with `using` and `await using`.**
- **Fan out with `fanOut`** (`packages/core/src/concurrency/fanout.ts`), never `Promise.all` over user-sized input. Its rules are in `edgar-safety`.

## Tests

- Tests live in the package's `tests/` folder, mirroring `src/`: `src/client/mapping.ts` is tested in `tests/client/mapping.test.ts`. Fixtures and fakes live in `tests/fixtures/`.
- Run with `bun test --randomize`, so no test depends on another's order.
- Assert error **codes** and kinds, never message prose: `expect(result).toMatchObject({ ok: false, error: { code: 'error_github_not_found' } })`.
- Unit tests only: in process, no network, no child process. Outside services are fakes behind the same port, such as a fetcher that replays fixture responses (`extensions/linear/tests/fixtures/replay.ts`).
- Every non-trivial handler, including every failure branch, has a test that makes it run.
- A regression test fails before its fix. Run it on the old code and see it fail.
- To prove a test guards a line, delete the line and see the test fail. If nothing fails, the test does not exist yet.
- For a parser or a mapping, also test the edges: `0`, the empty string, `null`, the empty array, the maximum and one past it.

Database tests:

- A database test file ends in `.database.test.ts`. The `bunfig.toml` of each package that has them keeps them out of `bun test`.
- Run them with `bun run test:database` in that package, with `EDGAR_DATABASE_OWNER_URL` set to the owner URL of a test server, such as the compose database on `127.0.0.1:54329`.
- Each file opens its own database with `const fresh = await freshDatabase();` and drops it with `afterAll(fresh.drop);` (`packages/database/src/harness/fresh.ts`).
- The fresh database signs in as a login of its own that is a member of `edgar_application`, as the server does, so a query the role may not run fails the test. Setup that needs the owner, such as deleting rows, ending a session or reading other sessions in `pg_stat_activity`, says so with `asOwner(database, (open) => ...)`, which runs on the owner's pool. A connection, engine or server a test starts itself signs in with `fresh.applicationURL`; `fresh.url` is the owner's, only for migrations and role changes. Never grant the role a right only a test needs.
- Test grants by running a statement as the application role with `runStatement(database, statement, 'application')`.
- Test a race with `race` from `@edgar/database/harness`: it holds two transactions at a meeting point, with no sleeps.

## Database queries and performance

- Query through the typed `Database` (Kysely). Bind values; build raw SQL only with Kysely's `sql` tag and `sql.id`.
- Write in `transaction(database, body)` from `@edgar/database` (`packages/database/src/transaction/execute.ts`). It retries serialization failures and deadlocks (`40001`, `40P01`) up to 5 times with jitter, and rolls back when the body returns an error. The body makes no network call and runs no query in parallel.
- Read outside a transaction with `read(database, body)`, which maps outages and timeouts to a failure.
- Every connection starts with a 5 s statement timeout, a 2 s lock timeout, a 10 s idle-in-transaction timeout and `TimeZone=UTC`; a pool has 10 connections by default (`defaultSessionLimits` in `packages/database/src/postgres/pool.ts`).
- Mind the connection budget: each worker's pool plus its wake listener, plus the API pool (`connectionBudget` in `packages/doctor/src/checks/connections.ts`). The doctor fails when it passes the server's `max_connections`.
- The claim and poll queries have their own partial indexes: `runs_claim_index` and `runs_wake_index` in `0004_engine.ts`, `leases_expires_index`, `signals_kept_index`. A new `WHERE`, `JOIN` or `ORDER BY` on a growing table needs an index whose leading columns serve it.
- Run `EXPLAIN (ANALYZE, BUFFERS)` on a database with realistic row counts. A sequential scan on a large table in a loop that runs every second is a bug.
- No N+1: one set-based query, a join, or `= ANY($1)` with an array, never a query per item in a loop.
- Every list is bounded by a limit and a cursor.
- Read-decide-write is one statement: `UPDATE ... WHERE status = 'pending'` and check the rows it returned, or `FOR UPDATE SKIP LOCKED` as `claimStatement` in `packages/engine/src/store/claim.ts` does.
- Stream large bodies and stop at a byte cap (`readBounded` in `packages/core/src/logs/stream.ts`, `boundedText` in the GitHub client) rather than reading everything into memory.

## Checks per package

Run these for each package you touched and for its direct dependents. Do not run the full repository gate unless you were asked to.

| Check          | Command                                                         | Where                                                                                                                                   |
| -------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Unit tests     | `bun test --randomize`                                          | the package folder                                                                                                                      |
| Database tests | `bun run test:database` with `EDGAR_DATABASE_OWNER_URL`         | `apps/edgard`, `packages/access`, `packages/agents`, `packages/database`, `packages/engine`, `packages/runtime`, `extensions/workflows` |
| Types          | `bunx tsrs --noEmit -p tsconfig.json`                           | the package folder                                                                                                                      |
| Lint           | `bunx oxlint --type-aware --type-check --deny-warnings <paths>` | the repository root                                                                                                                     |
| Format         | `bunx oxfmt --check <paths>`, then `bunx oxfmt <paths>` to fix  | the repository root                                                                                                                     |

A new package needs a `package.json` (`"private": true`, a name `@edgar/<name>` or `@edgar/extension-<name>`, `catalog:` versions, scripts `check` and `test`), a `tsconfig.json` that extends `@edgar/typescript-config/base.json`, and `bun install` at the root to link it.

## Lessons from real defects

Each cost a fix once. Each is a rule now, with its reason.

- **Run each check bare and read its exit code.** A check piped into `tail` reports `tail`'s exit code, so a format failure once passed as green. Run `bunx oxfmt --check .` alone and look at `$?`, or record each command's exit code by name and fail when any is not 0.
- **Run the command CI runs, where CI runs it.** Flags matter: `oxlint` without `--type-check` and `bun test` without `--randomize` pass code that CI refuses. Run the gate in a Linux container on the same image as CI, not only on your own machine.
- **Update a branch that is behind before you merge it, when main changed the same package.** Two pull requests that were each green on their own once turned main red together: one changed a test of a pull request body, the other changed that body's layout. When main gained a change in a package your branch touches, update the branch and wait for CI on the new head.
- **When you widen a value, follow it through every schema.** A value accepted in one place (a short commit id) and refused by an output schema further on breaks the route for good once such a value is stored. Grep the value's name and its pattern across `packages/contracts`, `packages/configuration`, the database row parsers and the console.
- **A new reading of a state lives in one shared function.** The server and the console each worked out "declined" on their own and disagreed. Put such a rule in `packages/contracts` and call it from both (`edgar-architecture`, "Where a rule lives").
- **Trust a captured answer over a documented one.** A schema written from a vendor's documentation refused the vendor's real answer, because the vendor left out a field it holds empty. Capture real answers into `tests/fixtures/` with fake values, and parse vendor answers with `z.object`, not `z.strictObject`.
- **Assert the whole object when you claim something is absent.** "No secret in the failure" is proved by asserting the whole error, `cause` included, not by checking one field.

## Good versus bad

A failure:

```ts
if (!parsed.success) return err(problem(errors, 'error_github_target_invalid', { target }));
```

```ts
if (!parsed.success) throw new Error(`bad target ${target}`);
```

Catching:

```ts
const sent = await fromPromise(
  () => request.fetch(url, init),
  (thrown) => thrown,
);
if (!sent.ok) return err(unanswered(call, sent.error));
```

```ts
try {
  const response = await request.fetch(url, init);
  return ok(await response.json());
} catch {
  return ok([]);
}
```

The second hides an outage as an empty list, and catches its own parse error.

A test:

```ts
expect(result).toMatchObject({
  ok: false,
  error: { code: 'error_github_rate_limited', retry: 'temporary' },
});
```

```ts
expect(result.error.message).toContain('rate limited');
```

A query:

```ts
const rows = await database
  .selectFrom('runs')
  .select(['id', 'status'])
  .where('id', '=', sql<string>`ANY(${ids})`)
  .execute();
```

```ts
for (const id of ids)
  rows.push(await database.selectFrom('runs').selectAll().where('id', '=', id).executeTakeFirst());
```

## Checks before finishing

- [ ] The failing test was written first and seen to fail.
- [ ] Every new failure is a catalog code with a kind and a fix; no prose is asserted in tests.
- [ ] No `as`, `!`, `any`, `//` comment, disabled check or dropped `Result`.
- [ ] Every exported function has its JSDoc; every function is within 50 lines.
- [ ] Every switch on a union ends in `satisfies never`.
- [ ] Every new query is bounded, indexed for its access pattern, and free of N+1.
- [ ] The checks in the table pass for every package you touched, with the exact commands recorded.

## Output shape

For a change: the files changed, the tests added (count and names), and each check with its exact command and pass or fail. Then any design choice you made and why, and anything left undone.

For a review: one finding per line, most serious first, as `[blocker|major|minor] path:line: what is wrong, why it matters, the smallest fix`. Name every site of the same root cause in one finding.

Next: `edgar-extensions`.
