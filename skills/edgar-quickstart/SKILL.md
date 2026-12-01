---
name: edgar-quickstart
description: 'Load when a person wants to run EDGAR from this repository for the first time: install, the local database, a workspace with edgar init, edgar doctor, starting edgard, the demo run, and the first API command. Triggers: set up, install, quickstart, get started, run locally, demo.'
---

# Start EDGAR from this repository

This skill stands alone: it is for running EDGAR, not changing it. To change EDGAR, start at `edgar` and follow its reading order.

EDGAR is not released yet, so it runs from a clone. This skill takes a person from a fresh clone to a demo run they can watch. It uses only commands that exist in this repository: `apps/cli/src/main.ts` for `edgar`, `apps/edgard/src/main.ts` for `edgard`, and `compose.yaml` for the database.

Judge in this order: correctness, then security, then data safety, then performance, then simplicity. To find why a run failed later, load `edgar-debug-run`.

## When to use

- A person asks to install, set up or try EDGAR on their machine.
- A person has a clone and does not know which command comes next.
- Not for writing code: that is `edgar-engineering`.

## What you need

| Tool                | Version                                                | Why                                                         |
| ------------------- | ------------------------------------------------------ | ----------------------------------------------------------- |
| Bun                 | 1.4.5, the `packageManager` in the root `package.json` | runs every part and installs the packages                   |
| Git                 | recent                                                 | gets the code                                               |
| Docker with Compose | recent                                                 | runs the database from `compose.yaml`                       |
| Linux with systemd  | recent                                                 | only for agent sessions; everything else also runs on macOS |

## Procedure

Run each command from the root of the repository unless the step says otherwise. Check each step's result before the next one.

1. **Install the packages.**

   ```bash
   bun install
   ```

2. **Start the database.**

   ```bash
   docker compose up -d database
   ```

   It listens on `127.0.0.1:54329`. The owner role is `edgar`, the database is `edgar`, and the password is `EDGAR_DATABASE_PASSWORD` from the shell, or `edgar` when that is not set. Wait until `docker compose ps` shows it healthy.

3. **Create a workspace** outside the repository. `bun run` runs from the repository root, so give an absolute path.

   ```bash
   bun run edgar init "$HOME/edgar-workspace"
   ```

   It prints `Created the starter workspace in <folder> (<n> files):` and the list: `edgar.toml`, `edgar.config.ts`, `.env.example`, `.env`, `.gitignore`, `README.md`, `agents/orchestrator/AGENT.md`, an `AGENT.md` for each agent the workflows run except `writer` (`triage`, `analyst`, `planner`, `implementer`, `reviewer`, `bouncer`, `fixer`, `merger`, `verifier`, `reviser`, `answerer`, `investigator`), `skills/workspace-rules/SKILL.md` and `projects/example/edgar.toml`. The starter mounts `github`, `linear`, `claude-code` and `codex`; every other built-in extension is opt-in. `.env` is written at mode 0600 with a fresh password for the application role, and is never written over, even with `--force`.

4. **Fill in `.env`.** In `EDGAR_DATABASE_URL`, replace `CHANGE_ME` with the database password from step 2. Leave `EDGAR_APPLICATION_DATABASE_URL` as `edgar init` wrote it. The person types any token themselves; you never read, print or paste a token.

5. **For a first run with no tokens, mount no extensions.** Replace `edgar.config.ts` in the workspace with:

   ```ts
   import { defineConfig } from '@edgar/core';

   export default defineConfig({
     extensions: [],
   });
   ```

6. **Check the workspace.**

   ```bash
   bun run edgar doctor "$HOME/edgar-workspace"
   ```

   Each line is `pass`, `WARN`, `FAIL` or `skip`, a check name (such as `workspace`, `projects`, `agents`, `skills`, `extensions`, `environment`, `access`, `database`, `application database`, `connections`) and a detail. Every warning and failure names its fix. It exits 0 when no check fails and 1 otherwise. A warning that the project has no `[[checks]]` is fine for the demo. Fix every `FAIL` before the next step.

7. **Start `edgard`.**

   ```bash
   EDGAR_WORKSPACE="$HOME/edgar-workspace" bun run edgard
   ```

   With no role it runs `all`: the API and the engine in one process. On start the engine applies the migrations as the owner and gives `edgar_application` its login from `EDGAR_APPLICATION_DATABASE_URL`. It writes JSON lines; look for `"message":"started"` with the URL, by default `http://127.0.0.1:4100`. The other roles are `serve` (API only, never migrates), `work` (engine only) and `workers` (prints the worker process count).

8. **Check its health** in another terminal.

   ```bash
   curl http://127.0.0.1:4100/health
   ```

   It answers `{"ok":true,"failing":[]}` with status 200, or 503 with the names of the failing checks.

9. **Start the demo run.** It needs no token and no coding agent.

   ```bash
   bun run edgar run demo "$HOME/edgar-workspace"
   ```

   It prints the run id and `follow it with: edgar events <run id>`. `--hold <seconds>` makes the demo's remote step wait after its effect, so you can stop a worker mid-run and watch another take over.

10. **Watch the run.**

    ```bash
    bun run edgar events <run id> "$HOME/edgar-workspace"
    ```

    Each line is an event: its number, time, type, actor and data. Run it again to see new events. It exits 1 when the run has no events yet.

11. **Try an API command.** API commands talk to a running `edgard`. Start `edgard` with `EDGAR_SOCKET` set to an absolute path (at most 100 characters), and run the command with the same `EDGAR_SOCKET`:

    ```bash
    EDGAR_SOCKET=/tmp/edgar/api.sock bun run edgar runs list
    ```

    Or set `EDGAR_URL` to edgard's address (https, or http only for `127.0.0.1`, `::1` or `localhost`), with `EDGAR_TOKEN` when a proxy in front asks for one. Every API command takes `--json` and `--help`.

## EDGAR facts

- `bun run edgar` is `bun apps/cli/src/main.ts` and `bun run edgard` is `bun apps/edgard/src/main.ts` (root `package.json` scripts).
- The local commands are `init`, `doctor`, `run demo`, `events`, `guard` (a hook for agent sessions, never run by hand) and `inspect tools`. Every other command is an API route: the `cli` entries in `packages/contracts/src/routes/table.ts`.
- Exit codes of `edgar`: 0 worked, 1 failed or refused, 2 wrong command line, 130 stopped with Ctrl-C (`exitCodes` in `apps/cli/src/commands/terminal.ts`).
- `edgard` exits 2 when an `EDGAR_` variable or the role is wrong, and 1 when a part does not start; its last log line names the part and the codes (`apps/edgard/src/main.ts`).
- `edgard` reads its own `EDGAR_` settings from the process environment (`apps/edgard/src/configuration.ts`); the workspace `.env` supplies the database URLs and tokens.
- On the local socket the caller is the local service account. It may read and act on runs, but never answer a question or decide an approval.
- Agent sessions need Linux with systemd and all six session variables (`EDGAR_SESSION_ROOT`, `EDGAR_SLOTS_ROOT`, `EDGAR_MIRRORS_ROOT`, `EDGAR_RUNS_ROOT`, `EDGAR_GUARD_ROOT`, `EDGAR_CLI`). Without them a worker runs every step except agent steps. The host files are in `packages/runtime/host/`.
- More detail: `docs/get-started/install.md`, `docs/get-started/quickstart.md`, `docs/reference/cli.md` and `docs/reference/environment.md`.

## Good versus bad

- Good: `bun run edgar init "$HOME/edgar-workspace"`. Bad: `bun run edgar init ./workspace`, which lands under the repository root.
- Good: run `edgar doctor` and fix each `FAIL` before starting `edgard`. Bad: start `edgard` and guess from its exit code.
- Good: "Open `.env` and paste your database password after `edgar:`." Bad: asking the person to paste a token into the chat, or echoing `.env`.
- Good: `edgar runs list --state failed` after setting `EDGAR_SOCKET`. Bad: inventing `edgar status` or `edgar start`: they do not exist.

## Checks before finishing

- [ ] The database is healthy, and `edgar doctor` reports no `FAIL`.
- [ ] `/health` answers `{"ok":true,"failing":[]}`.
- [ ] The demo run has events.
- [ ] No token was read, printed or pasted by you; `.env` is still mode 0600.
- [ ] Every command you gave exists in `apps/cli/src/main.ts` or the route table.

## Output shape

Report the steps done, each with its command and what it printed (the run id, the doctor's last line, the health answer). Then the step that failed, if any, with the doctor line or the log line that names it and its fix. End with the next step for the person, such as mounting an extension and adding its token to `.env`.
