# Contributing to EDGAR

Thank you for helping. This guide covers how to propose a change, set up the repository, run the checks and open a pull request. To use EDGAR, read the [documentation](docs/README.md). Coding agents also follow [AGENTS.md](AGENTS.md).

## Propose a change

Open an issue first, and wait until a maintainer accepts it, for anything beyond a small fix. A typo, a broken link or a one-line bug fix can go straight to a pull request.

Search open issues and pull requests before you write one. A good issue says:

- what you want, or for a bug, the steps that show it;
- what you expected and what happened;
- the code or docs it touches, if you know;
- how we will know it works.

Keep one problem per issue.

Do not report a security problem in a public issue. Follow [SECURITY.md](SECURITY.md).

Everyone who takes part in EDGAR follows the [code of conduct](CODE_OF_CONDUCT.md).

## Set up

You need:

| Tool                          | Version                                      | Why                                                           |
| ----------------------------- | -------------------------------------------- | ------------------------------------------------------------- |
| [Bun](https://bun.sh)         | 1.4.5, as `packageManager` in `package.json` | Installs packages and runs everything.                        |
| [Node.js](https://nodejs.org) | 24.11 or later, below 25                     | Some tools expect it.                                         |
| Git                           | any recent                                   |                                                               |
| Docker                        | any recent                                   | Only for the database tests and for running `edgard` locally. |

```bash
git clone https://github.com/kana-ai/edgar.git
cd edgar
bun install --frozen-lockfile
```

To run EDGAR itself, follow the [quickstart](docs/get-started/quickstart.md).

## Run the checks

| Command                                          | What it proves                                                                                                                                                                                                                  | When to run it                                                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run check`                                  | Every package type-checks (`tsrs --noEmit`), the whole tree is formatted (`oxfmt --check`), lint passes with types (`oxlint --type-aware --type-check --deny-warnings`), and `knip` finds no unused file, export or dependency. | Before every pull request.                                                                                                                |
| `bun run test`                                   | Every package's unit tests pass, in random order (`bun test --randomize`).                                                                                                                                                      | Before every pull request.                                                                                                                |
| `bun run --cwd <package> check`                  | One package type-checks.                                                                                                                                                                                                        | While you work.                                                                                                                           |
| `bun run --cwd <package> test`                   | One package's unit tests pass.                                                                                                                                                                                                  | While you work.                                                                                                                           |
| `bun run --cwd <package> test:database`          | The `*.database.test.ts` files pass against a real Postgres. Needs `EDGAR_DATABASE_OWNER_URL` and the database from `compose.yaml`.                                                                                             | When you change SQL, migrations or anything in `access`, `agents`, `database`, `engine`, `runtime` or `edgard` that touches the database. |
| `bun run --cwd packages/database database:drift` | The committed table types match the migrations.                                                                                                                                                                                 | When you add a migration.                                                                                                                 |
| `bun run format`                                 | Formats every file. It changes files; it is not a check.                                                                                                                                                                        | Before you commit.                                                                                                                        |

### Check one package

While you work, run the checks of the package you change and of the packages that import it. From the root of the repository:

| Check                                  | Command                                                      |
| -------------------------------------- | ------------------------------------------------------------ |
| Unit tests, in random order            | `bun test --randomize`, in the package folder                |
| Types                                  | `bunx tsrs --noEmit -p tsconfig.json`, in the package folder |
| Lint, with types                       | `bunx oxlint --type-aware --deny-warnings <package folder>`  |
| Format                                 | `bunx oxfmt --check <package folder>`                        |
| Unused files, exports and dependencies | `bunx knip`                                                  |

A check never fixes code. When one fails, change the code, not the check: do not edit the lint, format, `knip` or TypeScript settings to make a failure go away.

For the database tests:

```bash
docker compose up -d database
export EDGAR_DATABASE_OWNER_URL=postgres://edgar:edgar@127.0.0.1:54329/edgar
bun run --cwd packages/engine test:database
```

## Code rules

The rules are written so a command or a careful read of the diff can check them. [AGENTS.md](AGENTS.md#house-rules) lists them all. In short:

- **Expected failures are values.** Return `ok(value)` or `err(problem)` from `@edgar/core`. Each problem comes from the package's `src/error.ts` catalog, with a code, a kind, a description and a fix. `throw` only for a bug. `try`/`catch` lives only in `packages/core/src/result/capture.ts`.
- **Outside calls** are wrapped once per vendor, with one table from status or vendor code to a code, a retry state and how far the request got. Keep the original error as `cause`.
- **No escape hatches.** No `as`, `!`, `any`, `@ts-*` comment or lint-disable comment.
- **Small functions** (at most 50 lines), full-word names, folders by responsibility, no `utils` folder.
- **JSDoc on every export**; no `//` comments in new code.
- **Untrusted text** from outside is wrapped with `untrusted()` and reaches a prompt only through `fence`.
- **Secrets** stay `Secret` values until the one call that needs them. Never log, print or commit one.
- **No company or personal data** in code, tests, docs or examples. Use `example.com` and `acme`.

The TypeScript settings in `tools/typescript-config/base.json` turn on `strict` and every extra strict flag. The lint settings are in `.oxlintrc.json`.

## Test rules

- Tests live in the package's `tests/` folder and mirror `src/`.
- Only unit tests ship: in process, with no outside service and no child process. Database tests are named `*.database.test.ts`.
- Assert error codes, never message text.
- Every failure path you add has a test that makes it run.
- A regression test fails before its fix. Break the fix once, watch the test fail, then restore it.
- Tests run in random order, so each test sets up its own state.
- A probe, benchmark or one-off script is run, its result goes in the pull request, and the file is deleted.

## Add or change an extension

1. Read [Writing an extension](docs/guides/writing-an-extension.md) and an existing extension of the same kind.
2. Put it in `extensions/<name>`, as `@edgar/extension-<name>`, with its own `src/error.ts`, `tests/` and `check` and `test` scripts.
3. Declare every host it reaches in `hosts`, and every variable in `environment`, with tokens as `secret`.
4. Test its mapping table with real answers from the service, with tokens removed.
5. To let workspaces import it, add it to `packages/extensions/src/registry/builtin.ts`.
6. Add a guide in `docs/guides/`, a row in [docs/concepts/extensions.md](docs/concepts/extensions.md#extensions-that-ship-with-edgar), and link it from [docs/README.md](docs/README.md).

## Docs and skills change with the code

- A change to behavior updates its page in `docs/`, the package's `README.md` if it has one, and any skill in `skills/` that describes it, in the same pull request.
- A new or changed error code must show in [docs/reference/errors.md](docs/reference/errors.md).
- Run each command you document and paste its real output.
- Write plain, short English: one idea per sentence, common words, present tense.
- Something planned but not built is written as "not yet built".

## Commits

- The subject is one plain sentence that says what changes for the user, such as `Refuse a feeder whose workflow is not loaded`. No prefix like `feat:`.
- The body says why: the problem, and why this change fixes it.
- One logical change per commit.

### Sign off (DCO)

EDGAR uses the [Developer Certificate of Origin](https://developercertificate.org). By signing off, you state that you have the right to submit the change under the project's license.

```bash
git commit -s
```

This adds `Signed-off-by: Your Name <you@example.com>` to the message. To sign off the last commit: `git commit --amend -s --no-edit`. To sign off every commit on your branch: `git rebase --signoff main`.

## Open a pull request

1. Branch from `main`. Do not name the branch `edgar/...`: EDGAR uses that prefix for its own branches.
2. Make the change with its tests and docs. Keep it to one problem.
3. Run `bun run check` and `bun run test`.
4. Open the pull request and fill in the template: what changed, why, how you checked it.
5. Link the issue it closes.

Report only the checks you ran, with their result. Say what you did not check.

## License

EDGAR is licensed under the [Apache License 2.0](LICENSE). Your contribution is licensed the same way.
