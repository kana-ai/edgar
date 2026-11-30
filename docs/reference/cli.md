# Command line

The command line is `edgar`, in `apps/cli`. From the root of the repository, run it as `bun run edgar <command>`. Running `edgar` or `edgar help` prints the list of commands.

There are two kinds of commands:

- **Local commands** read a workspace folder and its database directly. They do not need `edgard` to run.
- **API commands** call a running `edgard`. There is one for each API route.

## Exit codes

| Code | Meaning                                                                                                   |
| ---- | --------------------------------------------------------------------------------------------------------- |
| 0    | It worked.                                                                                                |
| 1    | It failed, or the API refused the request. The problem and its fix are on stderr.                         |
| 2    | The command line is wrong. The usage is on stderr. For `edgar guard`, 2 also means "block the tool call". |
| 130  | You stopped an API command with Ctrl-C.                                                                   |

## Local commands

### edgar init

```text
edgar init <folder> [--preset starter|<file.toml>] [--force]
```

Creates a workspace in `<folder>`.

- `--preset starter` (the default) writes one example project and mounts every built-in extension except `google-iap`, `slack`, `claude-sdk`, `edgar-self`, `aikido`, `vanta` and `uptimerobot`, which a workspace opts in to.
- `--preset <file.toml>` reads a preset file instead. See [Preset files](#preset-files).
- `--force` writes over files that are already there. It never writes over `.env`.

`edgar init` refuses a symbolic link on the way to any file it writes. It writes `.env` with mode 600, with a fresh password for the application database role.

### edgar doctor

```text
edgar doctor [folder]
```

Checks a workspace (the current folder by default) and prints one line per check: `pass`, `WARN`, `FAIL` or `skip`. Each warning and failure has a fix. It checks:

- the workspace files and each project, and warns about a project with no `[[checks]]`;
- that the folder `[checks] scripts` names is a real folder of the workspace, when it is set;
- the agents in `agents/` and the skills in `skills/`;
- `edgar.config.ts`: each extension's options, its variables and its capabilities;
- each variable EDGAR or an extension reads (it never prints a value), and warns when `.env` can be read by others or sets variables nothing reads;
- who `google-iap` lets in, when it is mounted;
- the database: the server version and the `vector` and `pg_search` extensions;
- that the application database URL signs in with its own role, not the owner's;
- on a host that runs agent sessions (`EDGAR_SESSION_ROOT` is set), what a session needs at run time: `session launcher`, that `/usr/local/sbin/edgar-session-run` is there and executable, and one `runtime binary` line per mounted runtime, which runs its program (`claude` for `claude-code` and `claude-sdk`, `codex` for `codex`) with `--version` on `EDGAR_SESSION_PATH` and shows the version. A version older than the runtime supports, `2.1.332` for `claude-code` and `0.172.0` for `codex`, fails with `error_runtime_version_too_old`, naming the runtime, the version found and the minimum; `claude-sdk` states no minimum. A program that does not run shows the command and the end of what it wrote, with any key-shaped value redacted. On any other host it prints one `agent sessions` skip.
- `model prices`: that every model an agent names, as `model` or `fallback_model`, has a price in force in the database, since the model proxy refuses a call to a model with no price. An alias such as `sonnet` is read as the model id it names.

It exits with 0 when no check fails, and 1 otherwise.

### edgar run demo

```text
edgar run demo [folder] [--hold <seconds>]
```

Starts a run of the built-in demo workflow (`edgar.demo`) and prints its id. A running engine (`edgard work` or `edgard all`) then carries it out. `--hold` makes the demo's remote step wait that many whole seconds after its effect, so you can stop a worker in the middle and watch another one take the run over. It defaults to 0.

### edgar events

```text
edgar events <run id> [folder]
```

Prints the events of one run in order. Each line has the event number, the time, the type, the actor and the data as JSON. It exits with 1 when the run has no events.

### edgar guard

```text
edgar guard --socket <path> [--shell <tool>]
```

EDGAR uses this command as a Claude Code `PreToolUse` hook inside agent sessions. You do not run it by hand. It reads the hook input from stdin, asks the session's guard at `--socket` whether the tool call may run, and prints the decision for Claude Code. Input it cannot read blocks the call. `--shell` names the EDGAR tool that Claude Code's Bash tool stands for (default `shell`).

### edgar inspect tools

```text
edgar inspect tools
```

Prints, as JSON, the tool schemas that `edgard` serves on `/mcp`.

### Preset files

A preset file is a TOML file for `edgar init --preset`:

```toml
[workspace]
name = "acme"
extensions = ["github", "linear", "claude-code"]

[access] # optional, as in edgar.toml
default_role = "none"

[[access.grants]]
email = "lead@example.com"
role = "admin"

[workers] # optional
slots = 4

[limits] # optional; unset limits keep their defaults
max_attempts = 5

[routing] # needed when two projects read one mount
default_project = "api"

[options.github] # optional, per extension
repos = ["acme/api", "acme/web"]

[[workspace.mounts]] # optional: an extension of the workspace's own
id = "status-stage"
from = "./extensions/status/index.ts"
export = "statusPage"
options = { path = "/api/incidents.json" }
environment = { STATUS_TOKEN = "STATUS_TOKEN_STAGE" }

[[workspace.mounts]] # optional: a built-in extension again, under its own id
id = "linear-stage"
extension = "linear"
environment = { LINEAR_API_KEY = "LINEAR_API_KEY_STAGE" }

[[projects]]
name = "api"
repositories = ["https://github.com/acme/api"]
labels = ["agent-authored", "needs-review"] # optional
feeders = [{ mount = "linear", workflow = "card.to-pr" }]

[projects.routing] # optional
aliases = ["public-api"]

[[projects]]
name = "web"
repositories = ["https://github.com/acme/web"]
feeders = [{ mount = "linear", workflow = "card.to-pr" }]
```

`extensions` lists built-in extension names: `github`, `linear`, `slack`, `claude-code`, `claude-sdk`, `codex`, `google-iap`, `edgar-self`, `aikido`, `vanta`, `uptimerobot`, `google-cloud-logging`, `docker`. Each is mounted under its own name. Options are checked against each extension's schema.

Each `[[workspace.mounts]]` entry mounts one more extension, under its own `id`. Up to 32 entries.

| Key           | Rule                                                                                                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | The mount id: lowercase letters, digits and dashes. No two mounts share an id, and an id from `extensions` is taken.                                                                          |
| `extension`   | A built-in extension name, to mount it again, such as a second `linear` with another key. Set either `extension` or `from`.                                                                   |
| `from`        | A file of the workspace that exports the extension: a `./` path to a `.ts` or `.js` file, with no `.` or `..` segment, so it never points outside the workspace. Absolute paths are refused.  |
| `export`      | The name the file exports the extension under, such as `statusPage`. Needed with `from`, and only there. It may not be a name another module already gives `edgar.config.ts`.                 |
| `options`     | The extension's options. For a built-in extension they are checked against its schema now; for a file of the workspace, when `edgar doctor` or `edgard` loads the configuration.              |
| `environment` | Variable renames, from the extension's own name to the one this mount reads, such as `{ LINEAR_API_KEY = "LINEAR_API_KEY_STAGE" }`. For a built-in extension, each name must be one it reads. |

`edgar init` writes one import per module and one call per mount into `edgar.config.ts`, every value as a JSON literal:

```ts
import { statusPage } from "./extensions/status/index.ts";

statusPage({"path":"/api/incidents.json"}, {"id":"status-stage","environment":{"STATUS_TOKEN":"STATUS_TOKEN_STAGE"}}),
linear(undefined, {"id":"linear-stage","environment":{"LINEAR_API_KEY":"LINEAR_API_KEY_STAGE"}}),
```

A project's `feeders`, `tracker`, `investigate` and `releases` name a mount by its id, such as `mount = "status-stage"`. `.env.example` lists the variables of each built-in mount under their new names, and for a file of the workspace the names its `environment` gives. `edgar init` does not copy the file: put it at its `from` path, then run `edgar doctor`, which names every variable it still needs.

`[access]`, `[workers]`, `[limits]`, `[routing]` and `[checks]` have the same keys and checks as in the [root edgar.toml](configuration.md#edgartoml), and `edgar init` writes them there. `workspace.default_role` is a short form of `[access] default_role`; set it in one place only.

A project can also carry `protected`, `analyze`, `bug_labels`, `branch`, `ci`, `labels`, `private`, `sign_off`, `feeders`, `setup`, `checks`, `[projects.routing] aliases`, `[[projects.investigate]]`, `[projects.releases]`, `[projects.stages.<step>]`, `[projects.approvals]`, and `[projects.slot_environment]` or `[projects.stack]` (not both), in the same shape as a [project edgar.toml](configuration.md). `edgar init` writes them into `projects/<name>/edgar.toml`, with `protected`, `analyze` and `bug_labels` under its `[project]`. `branch`, `ci`, `labels`, `private` and `sign_off` go on each of the project's repositories: `labels` is the list of up to 10 labels EDGAR adds to every pull request it opens there, written into each `[[repositories]]` entry. Routing is checked across the projects as a hand-written workspace is: two projects on one mount need `[routing]` (`error_routing_missing`), the default project must be a project of the preset (`error_routing_project_unknown`), and no name may belong to two projects (`error_routing_alias_duplicate`).

## API commands

These commands call `edgard`. Set one of:

- `EDGAR_SOCKET`: the path of the local socket, on the machine where `edgard` runs.
- `EDGAR_URL`: the address of `edgard`. Use https, or plain http only for `127.0.0.1`, `::1` or `localhost`. Set `EDGAR_TOKEN` too when a proxy in front of `edgard` asks for one.

Without either, every API command fails and says how to set one.

Every API command takes `--json` (print the answer as it came) and `--help` (print the usage). Words in angle brackets are positional. Flags take `--name value` or `--name=value`.

| Command                                                                                                                                                                                    | Role     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edgar whoami`                                                                                                                                                                             | viewer   | Shows who you are signed in as.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `edgar runs list [--state <state>] [--phase <phase>] [--project <slug>] [--ticket <id>] [--search <text>] [--finished-since <time>] [--ids <id,id>] [--cursor <cursor>] [--limit <1-200>]` | viewer   | Lists runs, newest first. `--state` is one of `pending`, `claimed`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`, `parked`. `--phase` is one of `waiting`, `running`, `queued`, `finished` (succeeded, failed or cancelled). `--search` keeps runs whose ticket, card key or title holds the text, in any case. `--finished-since` keeps runs that finished at or after an ISO time. Each run says when it finished and, when they are known, what it came to beyond its state (`review`, `merged`, `closed`, `declined` or `replaced` by a newer revision), the step a failed run stopped at, since when it waits on a person, whose request its card is, and the pull request it opened. Which person a wait is on is not yet built. `--ids` keeps only the runs named, up to 100, Chat runs included. The default limit is 50. |
| `edgar runs show <runId>`                                                                                                                                                                  | viewer   | Shows one run, with its open question or approval.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `edgar runs timeline <runId>`                                                                                                                                                              | viewer   | Shows a run's stages and steps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `edgar runs checks <runId>`                                                                                                                                                                | viewer   | Shows a run's checks, failed first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `edgar runs changes <runId>`                                                                                                                                                               | viewer   | Lists the files a run changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `edgar runs diff <runId> --path <file>`                                                                                                                                                    | viewer   | Shows the diff of one file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `edgar runs transcript <runId> [--cursor <cursor>]`                                                                                                                                        | viewer   | Shows a run's model and tool turns, oldest first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `edgar runs watch [--after <cursor>] [--wait <seconds>]`                                                                                                                                   | viewer   | Waits for changes after a position. The wait is at most 25 seconds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `edgar usage --from <date> --to <date> [--by day\|project\|agent\|runtime\|run\|step\|model] [--project <slug>] [--zone <zone>]`                                                           | viewer   | Shows spend and tokens. Dates are `YYYY-MM-DD` calendar days in `--zone` (an IANA zone, UTC by default); the window is 92 days at most. `--project` reads one project. Each row names the step that spent the most in it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `edgar releases --project <slug> [--environment <name>] [--cursor <cursor>] [--limit <1-50>]`                                                                                              | viewer   | Shows a project's release notes, newest release first: the cards each release shipped, breaking changes first. The default limit is 10.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `edgar runs retry <runId> --expected-version <n> [--from-stage <n>]`                                                                                                                       | operator | Starts a new run that retries this one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `edgar runs return <runId> --expected-version <n> --to-stage <n>`                                                                                                                          | operator | Sends a run back to an earlier stage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `edgar runs stop <runId> --expected-version <n> [--reason <text>]`                                                                                                                         | operator | Stops a run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `edgar writes resend <writeId>`                                                                                                                                                            | operator | Sends a failed card write-back again. Edgar first looks on the tracker for one that already landed, so it is never posted twice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `edgar answer <questionId> --option-id <id>` or `--text <text>`                                                                                                                            | operator | Answers a question a run asked. Give one of the two.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `edgar approve <approvalId> --expected-version <n> --decision approve\|deny [--reason <text>]`                                                                                             | operator | Approves or denies a side effect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `edgar members`                                                                                                                                                                            | viewer   | Lists the members.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `edgar extensions`                                                                                                                                                                         | viewer   | Lists the mounted extensions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `edgar memories search --q <text> [--project <slug>] [--cursor <cursor>] [--limit <n>]`                                                                                                    | viewer   | Searches project and agent memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `edgar memories capture --project <slug> --content <text>`                                                                                                                                 | operator | Proposes a memory for a project. The API also takes `tags`, but the command line cannot pass a list yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `edgar memories accept <memoryId>`                                                                                                                                                         | operator | Accepts a proposed memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `edgar config show`                                                                                                                                                                        | admin    | Shows the workspace settings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `edgar config preview --file edgar.toml\|edgar.config.ts --base-sha256 <hash> --content <text>`                                                                                            | admin    | Shows what a change to a settings file would do.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `edgar config apply --file edgar.toml\|edgar.config.ts --base-sha256 <hash> --content <text>`                                                                                              | admin    | Applies a change to a settings file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `edgar pause show`                                                                                                                                                                         | viewer   | Shows whether new work is paused, by whom and why, how many new runs wait, and the last pauses.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `edgar pause --reason <text>`                                                                                                                                                              | admin    | Pauses new work: runs that never started wait, runs under way carry on, nothing is dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `edgar resume`                                                                                                                                                                             | admin    | Resumes new work; the runs that waited start in order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `edgar feeds pause <project> <mount>`                                                                                                                                                      | admin    | Turns off the feeders of one mount of a project. They are not polled and keep their place, so nothing they would have read is lost. API: `POST /v1/projects/<project>/feeds/<mount>/pauses`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `edgar feeds resume <project> <mount>`                                                                                                                                                     | admin    | Turns them on again. They are polled at once, from where they stopped. API: `POST /v1/projects/<project>/feeds/<mount>/resumptions`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `edgar run card <project> <card> [--mount <mount>]`                                                                                                                                        | admin    | Starts a run for one card now, without waiting for the next poll. `<card>` is the card's id, key (such as `ENG-412` or `acme/web#12`) or link. The project's feeder for that mount reads the card and starts its run as a poll would, so a later poll starts no second run, and a card that has a run already answers with that run's id. `--mount` is needed when the project has feeders on several mounts. The answer waits a few seconds for a worker; when none has read the card yet, it names the request, and the run starts on the worker's next pass. A missing, closed or paused card is refused with its code. The linear and github feeders can read one card; others cannot yet. API: `POST /v1/projects/<project>/cards/<card>/runs`.                                                                                          |

`--expected-version` is the run's version as you last saw it. A stale version is refused, so two people cannot act on the same run at once.

On the local socket, the request comes from the local service account, not a person. It may not answer questions or decide approvals, and it may not store, test or remove credentials.

### Member credentials

A member's runs pay with that member's own subscription first (a Claude subscription token or a ChatGPT login), then other members' subscriptions, then API keys (see [Environment: model providers](environment.md#model-providers)). `edgar credentials add` reads the value from stdin, never from an argument, so it stays out of your shell history:

```text
claude setup-token                  # prints a Claude subscription token
edgar credentials add --provider anthropic --kind subscription < token.txt
edgar credentials add --provider openai --kind subscription < "$CODEX_HOME/auth.json"
```

- `--provider anthropic --kind subscription` is a Claude subscription token from `claude setup-token`. `--provider openai --kind subscription` is the whole `auth.json` that `codex login` writes after you sign in with ChatGPT (see [Codex: use a ChatGPT plan](../guides/codex.md#use-a-chatgpt-plan)). `--kind api_key` is an API key from the provider's console.
- Before storing it, EDGAR checks the value with one tiny model call. A value the provider refuses is not stored. A value that works but has used up its limit is stored as `limited`. A ChatGPT login is only read, since renewing it would change its refresh token; EDGAR keeps its tokens and account, never an API key the file holds.
- `--lent true` lends an API key to teammates' runs. It is used after their own API keys and before the workspace key. A subscription token serves every member's runs, lent or not, before any API key.
- The value is sealed with `EDGAR_SECRET_KEY` and never shown again. `edgar credentials list` shows its id, provider, kind, whether it is lent, its state (`active`, `limited`, `broken`) and when a limit ends.
- `edgar credentials test` marks a credential `broken` when the provider refuses it, and `limited` until its reset when it is rate limited. On a ChatGPT login it renews the login and saves the new tokens; a login OpenAI refuses to renew is marked `broken`.

The routes come from `packages/contracts/src/routes/table.ts`. A route with no command there has none here.
| `edgar credentials add --provider anthropic\|openai --kind subscription\|api_key [--lent true]` | viewer | Stores one of your own model credentials, read from stdin. See [Member credentials](#member-credentials). |
| `edgar credentials list` | viewer | Lists your credentials, never their values. A workspace admin sees every member's. |
| `edgar credentials remove <credentialId>` | viewer | Retires one of your own credentials. |
| `edgar credentials test <credentialId>` | viewer | Checks one of your own credentials with one tiny model call, or renews a ChatGPT login, and records what it found. |
