# Review checklist

Use this list when you review a pull request to EDGAR, as a person or as an agent. Each item names what to look for and where. A finding names its file, the lines it is about, how much it matters (blocker, major or suggestion) and why.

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
- Code branches on a failure code, such as `failureCode` or an outcome field, never on message text, at run time too. **Why:** a declined run could not be told from a failed one without a code (#377).
- A handler's refusal is logged at `info` with its route and code, never its sentence, and a shortcut that drops input logs why. **Why:** a silent refusal leaves no trace of a missed mention or a refused send (#251).
- A check that exits 127 or 126 is a setup failure: the run stops with that reason, never "checks failed". **Why:** a missing program is not a code problem, and an agent cannot fix it (#253).
- A failed probe keeps its own reason, such as `error_session_version_unreadable`, and never says "not installed". **Why:** the wrong reason sends the diagnosis the wrong way.
- A rate-limited call honours Retry-After, rests the credential per model where the provider limits per model, and a fallback model has its own price row. **Why:** otherwise the fallback is starved or refused as unpriced exactly when the main model fails (#382, #181).
- A wait on a person's merge also watches whether the pull request can still merge. A conflict EDGAR cannot resolve asks a person; it never closes the pull request to start again. **Why:** a ready pull request turned conflicting and its run waited for days (#215).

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

## 10. Child processes and the host

- A child process's end is judged by its exit code and `signalCode`, or by a flag the caller's own timer sets, never by `child.killed`. **Why:** on Bun 1.4.5 `killed` is true after a normal exit too, and every agent session failed to start (#411).
- A test of a runtime flag uses the values the target runtime really gives, probed on it, not the values its name suggests. **Why:** a test that assumed `killed`'s values passed while every session failed (#411).
- Every spawn and host command has a timeout and a kill signal. **Why:** a hung download or host command holds a worker for ever (#317).
- An extension never starts a process or reads a host file. A host capability, such as a dev stack, goes through a root-owned helper with a fixed set of commands. **Why:** that is the extension boundary; sessions and checks reach only loopback (#360).

## 11. Updates and stored data

- A worker treats an outbox kind, owed slot or subscriber it does not know, in a row a newer release may have written, as temporary, never as dead. **Why:** during a rolling update, older workers dead-lettered a newer release's writes (#255, #266).
- A worker takes only runs of its own release or an older one. **Why:** an older worker took a newer release's runs and failed them (#357).
- A new field on a stored or queued schema, such as a run's input or a queued notice, is optional. A strict schema is never loosened to make old rows parse. **Why:** runs in flight and queued rows must still parse after an update.
- A removed union or enum value is checked in every `satisfies Record<…>` table and in every reader of stored rows, in every package. **Why:** a removed value strands stored data, and those tables live in other packages.
- A capability with several mounts of one kind gets one outbox row per mount. **Why:** keeping only the first mount silently drops a second notifier.

## 12. Text people read

- Every text EDGAR shows a person, such as a card title, a comment, a chat post, an email or the console, names things as their owner names them and links by name. It never shows a raw id, uuid, fingerprint or placeholder such as `<hex>`. **Why:** a card titled with a normalized log line could not be read (#83, #97, #351).
- A failure names the step, the cause, and links the run by name. **Why:** a generic failure comment left a person nothing to act on.

## 13. Web console (`apps/web`, `packages/ui`)

- A control renders only when it is wired to a real action. Identity props are required, never defaulted to demo data. **Why:** no-op buttons and a demo person reached the live console (#279, #355).
- Every screen and section draws its loading, empty, filtered empty, error and denied states. A failed fetch is never drawn as no data, and "not found" is not "did not load". **Why:** failed tabs and lists vanished without a word (#303, #371, #403).
- A new list that can grow pages with the shared `Pagination` from `@edgar/ui`, 20 rows first, side panels too. Never add a Load more. **Why:** unpaged lists force scrolling through rows nobody asked for (#315).
- A list's footer is fixed: the shared `Pagination` sticks to the bottom of the area that scrolls, and the rows scroll under it. Never wrap it in a scroller of its own, and keep it a child of the box that holds its rows. **Why:** footers scrolled away with the rows on an agent's page and on Usage (#894).
- `sr-only` goes on a wrapping `div` inside a positioned parent, never on a `<table>`. **Why:** a hidden chart table stretched the Usage page past the viewport (#262).
- Rows are separated by dashed rules between rows only, a notice has no box, there are no avatars or initials tiles, and each empty or state page draws one Hairline figure. **Why:** these are the console's design rules on every screen.
- Anything time-based on a live screen ticks on the client; a server refresh brings only new facts. **Why:** the run timeline froze during long model calls.
- Money of $1,000 or more shows compact, as `formatCents` does, a "no cap" sentinel never shows as a value, and code and logs scroll in `CodeWell`, never wrap. **Why:** the console reads the same on every screen.
- A loader that reads every page of a cursor route stops on a repeated cursor. **Why:** a route that returned the same cursor for ever hung the tests.

## 14. The pull request

- The commit subject says what changes for the user; the body says why.
- Every commit is signed off (`Signed-off-by:`).
- The description lists the checks that were run, and what was not checked.
- The description ends with `Gate: GATE-GREEN <full sha>`, naming the head that passed every check. **Why:** whoever merges must see which exact head was checked.
