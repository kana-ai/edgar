# Quickstart

This guide starts EDGAR on your laptop and runs the built-in demo workflow. It takes about ten minutes. You need the tools from [Install](install.md).

The demo workflow needs no tokens and no coding agent. It shows that the engine, the database and the API work.

## 1. Install the dependencies

From the root of the repository:

```bash
bun install
```

## 2. Create a workspace

A workspace is a folder that holds your settings. Create one outside the repository:

```bash
bun run edgar init "$HOME/edgar-workspace"
```

You should see a list of twenty-one files:

```text
Created the starter workspace in /home/you/edgar-workspace (21 files):
  edgar.toml
  edgar.config.ts
  .env.example
  .env
  .gitignore
  README.md
  agents/orchestrator/AGENT.md
  agents/triage/AGENT.md
  agents/analyst/AGENT.md
  agents/planner/AGENT.md
  agents/implementer/AGENT.md
  agents/reviewer/AGENT.md
  agents/bouncer/AGENT.md
  agents/fixer/AGENT.md
  agents/merger/AGENT.md
  agents/verifier/AGENT.md
  agents/reviser/AGENT.md
  agents/answerer/AGENT.md
  agents/investigator/AGENT.md
  skills/workspace-rules/SKILL.md
  projects/example/edgar.toml

Next: fill in .env (it already holds the generated application database password), then run `edgar doctor /home/you/edgar-workspace`.
```

| File                              | What it holds                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `edgar.toml`                      | The workspace name, its projects, the database variable and the server port. See [Configuration](../reference/configuration.md). |
| `edgar.config.ts`                 | The extensions the workspace mounts.                                                                                             |
| `.env`                            | Your secrets. It is written with mode 600 and never written over.                                                                |
| `.env.example`                    | The same variables with no secrets, safe to commit.                                                                              |
| `.gitignore`                      | Keeps `.env` and `.edgar/` out of Git.                                                                                           |
| `README.md`                       | What each file is for, and the variables each extension reads.                                                                   |
| `projects/example/edgar.toml`     | One project and its repository.                                                                                                  |
| `agents/<name>/AGENT.md`          | The instructions of a permanent agent: the orchestrator, and short generic versions of the agents the workflows run.             |
| `skills/workspace-rules/SKILL.md` | A skill any agent can use.                                                                                                       |

## 3. Start the database

`.env` starts like this, with two fresh passwords:

```text
EDGAR_DATABASE_URL=postgres://edgar:<a generated password>@127.0.0.1:54329/edgar
EDGAR_DATABASE_PASSWORD=<the same generated password>
EDGAR_APPLICATION_DATABASE_URL=postgres://edgar_application:<another generated password>@127.0.0.1:54329/edgar
GITHUB_TOKEN=
GITHUB_APP_ID=
GITHUB_APP_INSTALLATION_ID=
GITHUB_APP_PRIVATE_KEY=
LINEAR_API_KEY=
CLAUDE_CODE_OAUTH_TOKEN=
CLAUDE_CODE_OAUTH_TOKENS=
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
```

Start the database with this file, so its owner password matches `EDGAR_DATABASE_URL`. From the root of the repository:

```bash
docker compose --env-file "$HOME/edgar-workspace/.env" up -d database
```

Postgres sets the owner password only when it creates its volume. If the `edgar` volume already exists with another password, put that password in `EDGAR_DATABASE_URL` instead.

Leave `EDGAR_APPLICATION_DATABASE_URL` as it is. If you write your own password there, use at least 16 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`; EDGAR refuses any other password.

EDGAR uses two database roles. The owner role (`edgar`) only runs migrations. The application role (`edgar_application`) does everything else, with fewer rights.

## 4. Mount no extensions for now

The starter workspace mounts GitHub, Linear, Claude Code and Codex. Each one needs a token. For the demo, mount none. Replace `edgar.config.ts` with:

```ts
import { defineConfig } from '@edgar/core';

export default defineConfig({
  extensions: [],
});
```

You can add them back later. Each [guide](../README.md#guides) shows how.

## 5. Check the workspace

```bash
bun run edgar doctor "$HOME/edgar-workspace"
```

The doctor checks your files, your extensions, your variables and the database. Each failure names its fix. When all is well, it ends with:

```text
  pass  extensions            none mounted
  ...
  pass  database              Postgres 18; vector 0.8.6, pg_search 0.27.0
  skip  model prices          skipped until edgard applies the migrations, on its first start
  pass  application database  the server signs in with its own role, not the owner

All checks passed.
```

It also warns that the project has no `[[checks]]`, and that `.env` sets `GITHUB_TOKEN` and other tokens that nothing reads. Both are fine for the demo. It skips `model prices` until `edgard` creates the database tables in step 6; run it again after that to check them.

## 6. Start edgard

```bash
EDGAR_WORKSPACE="$HOME/edgar-workspace" bun run edgard
```

With no role, `edgard` runs both parts in one process: the API and the engine. On start, the engine signs in as the owner, applies the database migrations, and gives `edgar_application` its login with the password from `EDGAR_APPLICATION_DATABASE_URL`. You do not set that password in Postgres yourself. `edgard` writes JSON log lines. Look for a line with `"started"` and the URL it listens on: `http://127.0.0.1:4100`.

Check its health in another terminal:

```bash
curl http://127.0.0.1:4100/health
```

It answers `{"ok":true,"failing":[]}` when every check passes.

## 7. Run the demo workflow

In another terminal, from the root of the repository:

```bash
bun run edgar run demo "$HOME/edgar-workspace"
```

It prints a run id and the command to follow it:

```text
<run id>
follow it with: edgar events <run id>
```

Print the run's events:

```bash
bun run edgar events <run id> "$HOME/edgar-workspace"
```

Each line is one event: its number, its time, its type, who made it and its data. Run the command again to see new events while the engine works.

## What next

- Connect your tools: [GitHub](../guides/github.md), [Linear](../guides/linear.md), [Slack](../guides/slack.md).
- Add a coding agent: [Claude Code](../guides/claude-code.md), [Claude Agent SDK](../guides/claude-sdk.md), [Codex](../guides/codex.md).
- Learn the parts: [Work items and runs](../concepts/work-items-and-runs.md).
- Run EDGAR on a server: [Self-hosting](../operating/self-hosting.md).

## When something fails

- `edgar doctor` names every problem with its fix. Run it first.
- Look up an error code in [Error codes](../reference/errors.md).
- `edgard` exits with code 2 when an `EDGAR_` variable is wrong, and with code 1 when a part does not start. Its last log line names the part and the codes.
