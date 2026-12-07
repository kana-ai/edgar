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

| Command                                          | What it proves                                                                                                                                                                                                                  | When to run it                                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run check`                                  | Every package type-checks (`tsrs --noEmit`), the whole tree is formatted (`oxfmt --check`), lint passes with types (`oxlint --type-aware --type-check --deny-warnings`), and `knip` finds no unused file, export or dependency. | Before every pull request.                                                                                                                                                  |
| `bun run test`                                   | Every package's unit tests pass, in random order (`bun test --randomize`).                                                                                                                                                      | Before every pull request.                                                                                                                                                  |
| `bun run --cwd <package> check`                  | One package type-checks.                                                                                                                                                                                                        | While you work.                                                                                                                                                             |
| `bun run --cwd <package> test`                   | One package's unit tests pass.                                                                                                                                                                                                  | While you work.                                                                                                                                                             |
| `bun run --cwd <package> test:database`          | The `*.database.test.ts` files pass against a real Postgres. Needs `EDGAR_DATABASE_OWNER_URL` and the database from `compose.yaml`.                                                                                             | When you change SQL, migrations or anything in `access`, `agents`, `database`, `doctor`, `engine`, `runtime`, `edgard` or `extensions/workflows` that touches the database. |
| `bun run --cwd packages/database database:drift` | The committed table types match the migrations.                                                                                                                                                                                 | When you add a migration.                                                                                                                                                   |
| `bun run format`                                 | Formats every file. It changes files; it is not a check.                                                                                                                                                                        | Before you commit.                                                                                                                                                          |

### Check one package

While you work, run the checks of the package you change and of the packages that import it. From the root of the repository:

| Check                                  | Command                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------ |
| Unit tests, in random order            | `bun test --randomize`, in the package folder                            |
| Types                                  | `bunx tsrs --noEmit -p tsconfig.json`, in the package folder             |
| Lint, with types                       | `bunx oxlint --type-aware --type-check --deny-warnings <package folder>` |
| Format                                 | `bunx oxfmt --check <package folder>`                                    |
| Unused files, exports and dependencies | `bunx knip`                                                              |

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
5. To let workspaces import it, add it to `packages/extensions/src/registry/builtin.ts`. If it has required options, add it to the starter preset's opt-in list in `packages/generator/src/presets/starter.ts`, and run the `packages/generator` tests after any registry change. **Why:** otherwise every workspace `edgar init` makes fails to load.
6. Add a guide, `docs/guides/<name>.md`, with the sections in [The guide shape](#the-guide-shape). It holds every fact: setup, options, variables, hosts, limits, errors. Keep `README.md` short: what it gives, a mount snippet and a link to the guide. Add a row in [docs/concepts/extensions.md](docs/concepts/extensions.md#extensions-that-ship-with-edgar), and link the guide from [docs/README.md](docs/README.md).

## Add or update a dependency

The best new dependency is none. When you need one:

- Pin the exact version in the `catalog` of the root `package.json` and use `catalog:` in the package. Commit the `bun.lock` change with it.
- Bun runs no dependency's install script here: `trustedDependencies` in `package.json` is empty on purpose. A package that needs its script to work needs a security review that names it and says why.
- `bunfig.toml` sets `minimumReleaseAge`, so `bun add` and `bun update` skip versions published less than 7 days ago. Most malicious versions are found and removed within that time. To take an urgent security fix that is newer, run `bun update <package> --minimum-release-age=0` and say so in the pull request.
- CI scans `bun.lock` with OSV-Scanner. A known vulnerability that cannot be fixed yet goes in `osv-scanner.toml` with its id, a reason and an `ignoreUntil` date no more than 90 days away.

## Changes that get extra review

Some files run code with the repository's rights, or decide what is installed, built or told to an agent. A pull request that touches them gets a line-by-line review, and a maintainer may ask you to split it out:

| Path                                                          | Why                                                                           |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `.github/`                                                    | Workflows run with the repository's token and publish releases.               |
| `package.json`, `bun.lock`, `bunfig.toml`, `osv-scanner.toml` | They decide which code is installed and which known vulnerabilities pass.     |
| `tools/release/`                                              | It builds the tarballs people install.                                        |
| `packages/runtime/host/`                                      | The launcher runs as root on the EDGAR host; `sudoers` says who may start it. |
| `AGENTS.md`, `REVIEW.md`, `skills/`, agent and prompt files   | Coding agents follow them as instructions.                                    |
| Test fixtures and binary or encoded files                     | Hidden payloads have shipped in test files before. Say what each one holds.   |

A maintainer checks that each change there is needed for the problem the pull request names, reads the whole diff of a lockfile change, and does not merge a change whose purpose is unclear.

## AI-assisted contributions

You may use AI tools to write code, tests or docs. You are the author: you must understand every line, run the checks yourself and answer review questions about it.

- Say in the pull request which parts an AI tool wrote.
- Do not open pull requests for issues nobody accepted, and do not send many generated pull requests at once.
- Do not paste a tool's output as a security report. Check that the problem is real first, as [SECURITY.md](SECURITY.md) says.

A maintainer may close a pull request that looks generated and unchecked, without a detailed review.

## Write docs

Docs are for someone who has never seen EDGAR. Write so they can follow each page without help.

### Where a fact lives

Each fact has one home. Other pages link to it instead of copying it, because copies drift apart.

| Page                                     | What it holds                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| `README.md`                              | What EDGAR is, how it works in one table, a quick start, and links. Nothing it can link to. |
| `docs/get-started/`                      | The steps of a first run, with what you should see at each one.                             |
| `docs/concepts/`                         | How a part works and why: runs, workflows, extensions, sessions, security.                  |
| `docs/guides/<name>.md`                  | Everything about one extension, in the guide shape below.                                   |
| `docs/reference/`                        | Every command, key, variable and error code, complete and exact.                            |
| `docs/operating/`                        | Running EDGAR on a server: self-hosting, upgrades, releases.                                |
| `extensions/<name>/README.md`            | The npm page: what the extension gives, a minimal mount, and a link to its guide.           |
| `apps/*`, `packages/*`, `tools/*` README | For contributors: what the package holds, its exports, what it depends on, how to test it.  |

### The guide shape

Every extension guide has these sections, in this order: What it does, Before you start, Set it up, Options, Environment variables, Hosts it reaches, What it writes back, Limits, Errors, Troubleshooting. Leave out What it writes back only for an extension that only reads. The Errors section lists every code in the extension's `src/error.ts`.

### Style

- Plain, short English: one idea per sentence, common words, full words such as `repository` and `configuration`.
- Describe the code as it is today. Write "not yet built" for anything planned, and remove it when it ships.
- Keep table cells short. Move a long explanation out of the cell into a sentence below the table.
- Show what the reader should see: a command's output, or the line of `edgar doctor` that passes.
- Use `example.com`, `acme` and made-up ids. Never a real company, person, host, address or log.
- Describe what EDGAR guarantees and what an operator sets. Report a weakness as [SECURITY.md](SECURITY.md) says, never in the docs.
- Run `bun run format` before you commit.

### What the checks enforce

`bun run check` runs [`tools/docs`](tools/docs/README.md), which fails when:

- a relative link or `#anchor` in a Markdown file leads nowhere;
- a code in a `src/error.ts` catalog has no row in [errors.md](docs/reference/errors.md), or its row says something else, or a row names a code that is gone;
- the source names an `EDGAR_` variable that [environment.md](docs/reference/environment.md) does not list.

Each problem names the file and line, and the fix.

## Docs and skills change with the code

- A change to behavior updates its page in `docs/`, the package's `README.md`, and any skill in `skills/` that describes it, in the same pull request.
- A new or changed error code must show in [docs/reference/errors.md](docs/reference/errors.md).
- Run each command you document and paste its real output.
- Follow [Write docs](#write-docs).

### Changelog entries

Do not edit `CHANGELOG.md`. A change that users notice adds its own file under [`changes/`](changes/), named after the change, such as `changes/slack-thread-replies.md`. Its first line names the section, one of `### Added`, `### Changed`, `### Deprecated`, `### Removed`, `### Fixed` or `### Security`, and the entry follows as a list item, with links written from the root of the repository as in `CHANGELOG.md`:

```markdown
### Fixed

- A reply to a review on a pull request now goes to the pull request. See [work items and runs](docs/concepts/work-items-and-runs.md).
```

Each pull request adds a new file, so two pull requests never change the same lines. When a release is cut, `bun run release changelog <version>` moves every entry into `CHANGELOG.md` and deletes the files, as [Releasing](docs/operating/releasing.md#cut-a-release) says.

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

### Sign your commits

Please also sign your commits with an SSH or GPG key that you added to your GitHub account, so GitHub shows them as verified:

```bash
git config --global gpg.format ssh
git config --global user.signingkey ~/.ssh/id_ed25519.pub
git config --global commit.gpgsign true
```

Turn on vigilant mode in your GitHub settings, so a commit that claims to be yours but is not signed shows as unverified.

## Open a pull request

1. Branch from `main`. Without write access to this repository, fork it and branch in your fork. Do not name the branch `edgar/...`: EDGAR uses that prefix for its own branches.
2. Make the change with its tests, docs and [changelog entry](#changelog-entries). Keep it to one problem.
3. Run `bun run check` and `bun run test`.
4. Open the pull request and fill in the template: what changed, why, how you checked it.
5. Link the issue it closes.

Report only the checks you ran, with their result. Say what you did not check.

- Merge `main` into your branch as soon as you open the pull request, and keep it merged. **Why:** GitHub starts no `pull_request` CI run for a pull request that conflicts with `main`, so it waits looking half checked.
- Resolve a conflict by merging `main` into your branch, never by a rebase and a force push. A conflict only in changelog lines keeps both sides; a conflict in code means running every check again. **Why:** a rebase onto a stale `main` dropped merged work without a warning.
- End the description with `Gate: GATE-GREEN <full sha>`, the head on which `bun run check`, `bun run test` and every package's `test:database` passed on Linux. A later head that only merges `main` in without a conflict keeps that line, once CI is green on it. **Why:** whoever merges must see which exact head was checked.

### Merge a pull request

For maintainers:

1. `git fetch`, then check that `git merge-base --is-ancestor origin/main <head>` succeeds, so the head contains the latest `main`.
2. Check that CI is green on that head and that its `Gate:` line names it, or a head it only merged `main` into.
3. Merge with `gh pr merge <number> --squash --match-head-commit <head>`, then confirm that `gh pr view <number> --json state` says `MERGED`. Never judge the merge by the exit code of a pipe.

**Why:** a stale branch merged without the up-to-date check turned `main` red, and a piped merge command reported success on a refused merge.

## License

EDGAR is licensed under the [Apache License 2.0](LICENSE). Your contribution is licensed the same way.
