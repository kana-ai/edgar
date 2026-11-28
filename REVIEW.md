# Review checklist

Use this list when you review a pull request to EDGAR, as a person or as an agent. Each item names what to look for and where. A finding names its file, its line and why it matters.

## 1. It does what it says

- The change matches the issue and the pull request description. Nothing unrelated rides along.
- Edge cases: empty lists, missing optional fields, the first and last page, a retry after a crash.
- Every caller of a changed function still works. Search for them.
- A change to an API route, a schema, a configuration key, an environment variable or a CLI command is called out, and its docs are updated.

## 2. Failures are values, from the catalog

- An expected failure returns `err(problem)`; it does not throw.
- Each new code is in the package's `src/error.ts`, named `error_<snake_case>`, with the right `kind`, a description and a fix a person can act on.
- No `try`/`catch` outside `packages/core/src/result/capture.ts`.
- No dropped `Result`: a bare `f();` or `await f();` whose value is a `Result` is a bug.
- Outside calls: one mapping table per vendor. Only listed rows are `temporary`. A write that may have reached the server is retried only if it is safe to repeat. The original error is kept as `cause`.
- A `switch` on a union ends with `satisfies never`.

## 3. No escape hatches

- No `as`, `!`, `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `oxlint-disable` or `eslint-disable`.
- No edit to `.oxlintrc.json`, `.oxfmtrc.json`, `knip.json`, `tools/typescript-config` or a `tsconfig.json` that weakens a check.
- No `|| true` and no skipped test.

## 4. Untrusted text stays fenced

- Text from a tracker, a forge, chat or logs is wrapped with `untrusted()` where it enters, and reaches a prompt only through `fence`.
- No outside text decides a branch name, a shell command, a file path or a tool's arguments without a strict check.
- An outside author with no team role never starts a run that changes code.

## 5. Secrets stay secret

- Tokens are read with the `secret` schema and stay `Secret` values until the one call that needs them.
- No token in a log line, an error message, a URL, a command line, a test fixture or the diff.
- An extension reaches only the `hosts` it declares, through the context's `fetch` or `connect`.
- Agent sessions never receive a real provider key or the GitHub token.

## 6. Tests prove the failure paths

- Every new failure path has a test that makes it run.
- A bug fix has a test that fails without the fix.
- Tests assert codes, not message text, and pass in random order.
- Tests are unit tests: no network, no child process. Database tests are `*.database.test.ts`.
- Tests live in `tests/`, mirroring `src/`.

## 7. Shape and words

- Functions are at most 50 lines. Names use full words. No `utils` folder.
- Every export has a JSDoc. No `//` comments in new code.
- No company or personal data, real hosts or ids.

## 8. Docs are in step

- Behavior changes update `docs/`, the package `README.md` and any skill in `skills/`.
- New error codes show in `docs/reference/errors.md`.
- Commands in the docs were run, and their output is real.
- Anything not built is marked "not yet built".

## 9. Supply chain and CI

- A change to `.github/`, `package.json`, `bun.lock`, `bunfig.toml`, `osv-scanner.toml`, `tools/release/`, `packages/runtime/host/`, `AGENTS.md` or `skills/` is needed for the problem the pull request names. Read every line of it.
- A lockfile diff adds only the packages the manifest change needs, from the npm registry, with no git or tarball source.
- `trustedDependencies` stays empty, and no `preinstall`, `install`, `postinstall` or `prepare` script is added.
- Each new `uses:` is pinned to a full commit SHA with a version comment, and each image by digest. A job gets only the permissions it uses. No `pull_request_target`, and no `${{ github.event.* }}` text inside `run:`.
- A new `osv-scanner.toml` entry has a reason and an `ignoreUntil` date.
- A test fixture or binary file says what it holds and why it is there.

## 10. The pull request

- The commit subject says what changes for the user; the body says why.
- Every commit is signed off (`Signed-off-by:`).
- The description lists the checks that were run, and what was not checked.
