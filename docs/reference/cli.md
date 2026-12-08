# Command line

The command line is `edgar`, in `apps/cli`. From the root of the repository, run it as `bun run edgar <command>`. Running `edgar` or `edgar help` prints the list of commands.

There are two kinds of commands:

- **Local commands** read a workspace folder and its database directly. They do not need `edgard` to run.
- **API commands** call a running `edgard`. Nearly every API route has one. The few that only the web console and `/mcp` use are listed in [Routes with no command](#routes-with-no-command).

## Exit codes

| Code | Meaning                                                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------- |
| 0    | It worked.                                                                                                                  |
| 1    | It failed, or the API refused the request. The problem and its fix are on stderr, and a local command also prints its code. |
| 2    | The command line is wrong. The usage is on stderr. For `edgar guard`, 2 also means "block the tool call".                   |
| 130  | You stopped an API command with Ctrl-C.                                                                                     |

## Local commands

### edgar init

```text
edgar init <folder> [--preset starter|<file.toml>] [--force]
```

Creates a workspace in `<folder>`.

- `--preset starter` (the default) writes one example project and mounts every built-in extension except `google-iap`, `slack`, `email`, `claude-sdk`, `edgar-self`, `aikido`, `vanta`, `uptimerobot`, `google-cloud-logging`, `google-cloud-secret-manager`, `docker` and `screenshots`, which a workspace opts in to.
- `--preset <file.toml>` reads a preset file instead. See [Preset files](#preset-files).
- `--force` writes over files that are already there. It never writes over `.env`.

`edgar init` refuses a symbolic link on the way to any file it writes. It writes `.env` with mode 600, with a fresh password for the application database role.

### edgar doctor

```text
edgar doctor [folder]
```

Checks a workspace (the current folder by default) and prints one line per check: `pass`, `WARN`, `FAIL` or `skip`. Each warning and failure has a fix and a code, which the [error reference](errors.md) lists. It checks:

- the workspace files and each project, and warns about a project with no `[[checks]]`;
- that the folder `[checks] scripts` names is a real folder of the workspace, when it is set;
- the agents in `agents/`, the skills in `skills/`, and the skills each project carries (`project skills`);
- that each repository can be pushed through one code host: the mount it names, or the only one mounted;
- `chat replies`, when a mount offers a chat channel: on when the first channel that listens is found, as `edgard` picks it, and a warning (`error_chat_replies_off`) on the first chat mount when none listens, such as a Slack mount without its app token;
- `dev stack helper`, when a project has a `[stack]`: that the stack helper runs and its settings file names every setting it needs;
- `edgar.config.ts`: each extension's options, its variables and its capabilities;
- `secrets`: which secret store the workspace uses, `environment` or the provider and the mount that gives it; two mounts with a store fail with `error_secret_providers_many`;
- `membership`: the mounts whose `membership` gate decides who becomes a member, or that anyone who signs in does; a gate that cannot be built fails;
- `schedules`: each mount with a `schedule` and its period, or that no extension schedules work; a schedule that cannot be built fails;
- each variable EDGAR or an extension reads (it never prints a value), and warns when `.env` can be read by others or sets variables nothing reads;
- who `google-iap` lets in, when it is mounted;
- the database: the server version and the `vector` and `pg_search` extensions;
- that the application database URL signs in with its own role, not the owner's;
- on a host that runs agent sessions (`EDGAR_SESSION_ROOT` is set), what a session needs at run time: `session launcher`, that `/usr/local/sbin/edgar-session-run` is there and executable, and one `runtime binary` line per mounted runtime, which runs its program (`claude` for `claude-code` and `claude-sdk`, `codex` for `codex`) with `--version` on `EDGAR_SESSION_PATH` and shows the version. A version older than the runtime supports, `2.1.332` for `claude-code` and `0.172.0` for `codex`, fails with `error_runtime_version_too_old`, naming the runtime, the version found and the minimum; `claude-sdk` states no minimum. A program that does not run shows the command and the end of what it wrote, with any key-shaped value redacted. On any other host it prints one `agent sessions` skip.
- `agent runtimes`: that a mounted extension provides the runtime each agent names; it warns with `error_agent_runtime_missing` for one none does, since that agent's sessions cannot start;
- `agent tools`: that some mode an automated run uses, every mode but `interactive`, allows each tool an agent lists; it warns with `error_agent_tool_unallowed` for a tool no mode allows, since a session holds only the tools its run's mode allows and would silently lack it;
- `model prices`: that every model an agent names, as `model` or `fallback_model`, has a price in force in the database, since the model proxy refuses a call to a model with no price. A short name such as `sonnet` is read as the model id its mounted provider gives it. An agent on a runtime nothing provides is left to `agent runtimes`.
- `chat accounts`, when a chat extension that looks people up is mounted: that it finds each active member with no linked chat account by the address they sign in with; it warns with `error_member_chat_unfound` for each member it cannot find, since notices then show their name without a mention, with the `edgar members chat` command that links them, and with `error_chat_lookup_unavailable`, naming nobody, when the lookups fail. It looks up two members at once for at most 15 seconds, and `edgard` reuses each answer for 15 minutes.
- `checks on the base commit`: each project check that failed on its base commit in a run's checks within the last 7 days, read from what the runs stored. It warns with `error_project_check_fails_on_base` once per project and check, with the first lines the check failed with there and when that was first and last seen, so a check that broke, such as one that still runs a test folder the repository removed, is seen once, the day it breaks, rather than inside each run. It passes when there is none, and skips when the database cannot be read.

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
edgar guard --socket <path> [--shell <tool>] [--checkout <folder>]
```

EDGAR uses this command as a Claude Code hook inside agent sessions. You do not run it by hand. As the `PreToolUse` hook, it reads the hook input from stdin, asks the session's guard at `--socket` whether the tool call may run, and prints the decision for Claude Code. `--shell` names the EDGAR tool that Claude Code's Bash tool stands for (default `shell`).

With `--checkout`, it is the `PermissionRequest` hook, which Claude Code calls when it asks again about a call the guard allowed, such as an edit of a file it protects or a shell command it wants approved. It allows an edit inside that checkout outside its `.git` folder, and under a `.claude` folder only of a Markdown note, refuses an edit anywhere else, and allows every other call. Input the command cannot read blocks the call.

### edgar tools

```text
edgar tools --socket <path>
```

EDGAR uses this command inside agent sessions. You do not run it by hand. It serves the session's [tools of extensions](../concepts/sessions-and-sandbox.md#tools-of-extensions) over stdin and stdout as an MCP server, and asks the session's guard at `--socket` to run each call on the host.

### edgar inspect tools

```text
edgar inspect tools
```

Prints, as JSON, the tool schemas that `edgard` serves on `/mcp`.

### edgar code

```text
edgar code outline <file> [--root <folder>]
edgar code symbol <file> <name> [--root <folder>]
edgar code lines <file> <a-b> [<a-b> ...] [--root <folder>]
```

Reads code without opening a file slice by slice. Agent sessions can call it through their shell, whatever their runtime.

- `outline` prints the file's line count, then one line per function, method, class, interface, type, enum, namespace, const arrow function, object of functions and exported value: `<start>-<end>  <kind>  <name>`, indented by nesting. A nested name is dotted, such as `Cart.total`. A Go method is named by its receiver, such as `Server.Start`, and a Rust `impl` block by its type.
- `symbol` prints the named symbol whole, with line numbers. The name is plain (`total`) or dotted (`Cart.total`), and matches the end of a dotted name. When several symbols match, it prints each one.
- `lines` prints each range with line numbers, in one call. A single number is one line, and an end past the last line stops there. It reads any text file.

`outline` and `symbol` read `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, `.tsx`, `.go`, `.py` and `.rs` files, parsed with tree-sitter. For any other file they say the language is not supported and point to `lines`. A file with a syntax error is still outlined as far as it can be read.

It reads files only under `--root` (the current folder by default). A relative file is read from `--root`, and paths are printed relative to it. Each file is resolved with its links first, so a path or a link that leads outside `--root` is refused, as is a file over 5 MB. It is meant to run from the folder EDGAR is installed in, with `--root` set to the checkout, so that a checkout's own Bun settings and `.env` are never loaded. A refusal is one line on stderr with exit code 1. The parser loads only for `edgar code outline` and `edgar code symbol`.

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

`extensions` lists built-in extension names: `github`, `linear`, `slack`, `email`, `claude-code`, `claude-sdk`, `codex`, `google-iap`, `edgar-self`, `aikido`, `vanta`, `uptimerobot`, `google-cloud-logging`, `google-cloud-secret-manager`, `docker`, `screenshots`. Each is mounted under its own name. Options are checked against each extension's schema.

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

`[access]`, `[workers]`, `[limits]`, `[reminders]`, `[routing]`, `[checks]`, `[workflows]` and `[modes]` have the same keys and checks as in the [root edgar.toml](configuration.md#edgartoml), and `edgar init` writes them there. `workspace.default_role` is a short form of `[access] default_role`; set it in one place only. `[agents] skills` lists the workspace skills, up to 32.

A project can also carry `protected`, `never_edit`, `analyze`, `bug_labels`, `notices`, `branch`, `ci`, `labels`, `private`, `sign_off`, `forge`, `feeders`, `workflows`, `setup`, `checks`, `[projects.routing] aliases`, `[[projects.investigate]]`, `[projects.releases]`, `[projects.stages.<step>]`, `[projects.approvals]`, `[projects.extensions.<mount>]`, and `[projects.slot_environment]` or `[projects.stack]` (not both), in the same shape as a [project edgar.toml](configuration.md). `edgar init` writes them into `projects/<name>/edgar.toml`, with `protected`, `analyze` and `bug_labels` under its `[project]`. `branch`, `ci`, `labels`, `private`, `sign_off` and `forge` go on each of the project's repositories: `labels` is the list of up to 10 labels EDGAR adds to every pull request it opens there, written into each `[[repositories]]` entry. Routing is checked across the projects as a hand-written workspace is: two projects on one mount need `[routing]` (`error_routing_missing`), the default project must be a project of the preset (`error_routing_project_unknown`), and no name may belong to two projects (`error_routing_alias_duplicate`).

## API commands

These commands call `edgard`. Set one of:

- `EDGAR_SOCKET`: the path of the local socket, on the machine where `edgard` runs.
- `EDGAR_URL`: the address of `edgard`. Use https, or plain http only for `127.0.0.1`, `::1` or `localhost`. Set `EDGAR_TOKEN` too when a proxy in front of `edgard` asks for one.

Without either, every API command fails and says how to set one.

Every API command takes `--json` (print the answer as it came) and `--help` (print the usage). Words in angle brackets are positional. Flags take `--name value` or `--name=value`.

### whoami

#### edgar whoami

```text
edgar whoami
```

Role: viewer.

Shows who you are signed in as, and the name you set.

### account

#### edgar account name

```text
edgar account name --name <text>
```

Role: viewer.

Sets the name you go by: 1 to 120 characters once trimmed, with no control characters. It changes only your own account. API: `PATCH /v1/account`.

#### edgar account leave

```text
edgar account leave
```

Role: viewer.

Takes you out of the workspace. Your role becomes `none` and the model keys you stored are retired. Runs you started keep going and stay in history; a run that paid with one of your keys finds none at its next model call, and goes on with the other members' subscriptions or the workspace's keys. The last admin is refused with `conflict`. It applies at your next request. API: `DELETE /v1/account/membership`.

#### edgar account notifications

```text
edgar account notifications
```

Role: viewer.

Shows where EDGAR tells you things and which events go to each place: your linked chat handle, or none, and the chat service the chat extension names, your sign-in address, a chat and an email choice for each event (`waiting`, `finished`, `failed`, `keyRefused`, `dailySummary`), and the review level you picked for pull requests you write. An event you never changed shows its default, and a review level you never picked shows as `null`, which means the default, `just_fix_it`. API: `GET /v1/account/notifications`.

#### edgar account notifications when

```text
edgar account notifications when --event <event> --channel chat|email --on true|false
```

Role: viewer.

Turns one event on or off in one place, for you only. API: `PUT /v1/account/notifications/when`.

#### edgar account notifications review

```text
edgar account notifications review --level just_fix_it|ask_blockers|ask_everything|review_only
```

Role: viewer.

Sets your review level, for you only: how much EDGAR may fix on a pull request you wrote before it asks you. `just_fix_it` fixes every finding and pushes, `ask_blockers` asks before it touches a blocker, `ask_everything` asks before every fix, and `review_only` reviews and pushes nothing. Any other value is refused with `invalid_input`. API: `PUT /v1/account/notifications/review`.

#### edgar account notifications chat link

```text
edgar account notifications chat link
```

Role: viewer.

Links your chat account: the chat extension looks up the address you signed in with, never another, and its direct messages from the EDGAR app then reach you. When your chat service knows you by another address, an admin links it with `edgar members chat`. Each link is in the audit log. No chat account with that address is refused with `error_chat_user_not_found`; no chat extension, or a chat service failure, with `error_notifier_unavailable`. API: `POST /v1/account/notifications/chat`.

#### edgar account notifications chat unlink

```text
edgar account notifications chat unlink
```

Role: viewer.

Unlinks your chat account. Your chat choices are kept for a later link. API: `DELETE /v1/account/notifications/chat`.

#### edgar account notifications test

```text
edgar account notifications test
```

Role: viewer.

Sends you one test email, at once and not through the outbox, where your own notices go: the email mount's `to` addresses, or the address you signed in with when it sets `personal` to `self`. No email extension, or a refused send, is refused with `error_email_unavailable`. API: `POST /v1/account/notifications/test`.

### runs

#### edgar runs list

```text
edgar runs list [--state <state>] [--phase <phase>] [--project <slug>] [--ticket <id>] [--ticket-owner <text>] [--started-by me|<email>] [--repository <owner/name>] [--search <text>] [--since <time>] [--finished-since <time>] [--ids <id,id>] [--cursor <cursor>] [--offset <n>] [--limit <1-200>]
```

Role: viewer.

Lists runs, newest first. `--state` is one of `pending`, `claimed`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`, `parked`. `--phase` is one of `waiting`, `running`, `queued`, `finished` (succeeded, failed or cancelled, or merged and waiting for the deploy). `--ticket-owner` keeps runs whose card owner has exactly that name in the tracker. `--search` keeps runs whose ticket, card key or title holds the text, in any case. `--finished-since` keeps runs that finished at or after an ISO time. Each run says when it finished and, when they are known, what it came to beyond its state (`review`, `deploying` once merged and waiting for the deploy, `merged`, `closed`, `declined` or `replaced` by a newer revision), the step a failed run stopped at, since when it waits on a person, whose request its card is, and the pull request it opened; a retry that opens none shows the one of the run it retries. Which person a wait is on is not yet built. `--ids` keeps only the runs named, up to 100, Chat runs included. The default limit is 50.

#### edgar runs show

```text
edgar runs show <runId>
```

Role: viewer.

Shows one run, with its open question or approval, and each question it asked, with the answer it got.

#### edgar runs timeline

```text
edgar runs timeline <runId>
```

Role: viewer.

Shows a run's stages and steps. A step that waits on another run or pull request is tagged with how many hold it.

#### edgar runs step

```text
edgar runs step <runId> <stepId>
```

Role: viewer.

Shows one step of a run: its state, time, tokens and model requests, and what it produced. A wait on another run or pull request lists each one that holds it, with its link, why, and when the wait checks again.

#### edgar runs checks

```text
edgar runs checks <runId>
```

Role: viewer.

Shows a run's checks, failed first.

#### edgar runs changes

```text
edgar runs changes <runId>
```

Role: viewer.

Lists the files a run changed, with the lines each added and removed while the run's checkout is there.

#### edgar runs diff

```text
edgar runs diff <runId> --path <file>
```

Role: viewer.

Shows the diff of one file.

#### edgar runs transcript

```text
edgar runs transcript <runId> [--cursor <cursor>]
```

Role: viewer.

Shows a run's model and tool turns, oldest first.

#### edgar runs watch

```text
edgar runs watch [--after <cursor>] [--wait <seconds>]
```

Role: viewer.

Waits for changes after a position. The wait is at most 25 seconds.

#### edgar runs retry

```text
edgar runs retry <runId> --expected-version <n> [--from-stage <n>]
```

Role: operator.

Starts a new run that retries this one. It decides again whether the run's item comes from the team, by the grants as they stand now; see [Trust](../concepts/work-items-and-runs.md#trust).

#### edgar runs replay

```text
edgar runs replay <runId> --expected-version <n>
```

Role: admin.

Runs a card's run again on the current code, as a new run that writes nothing outward, to measure its cost and quality. See [Replays](../concepts/work-items-and-runs.md#replays).

#### edgar runs return

```text
edgar runs return <runId> --expected-version <n> --to-stage <n>
```

Role: operator.

Sends a run back to an earlier stage.

#### edgar runs stop

```text
edgar runs stop <runId> --expected-version <n> [--reason <text>] [--quiet true|false]
```

Role: operator.

Stops a run. With `--quiet true` nobody is told: no comment on its card, no update in its thread and no message to the person who started it. Use it to clear out runs nobody needs any more.

#### edgar runs delete

```text
edgar runs delete <runId> --expected-version <n>
```

Role: admin.

Deletes a finished run with everything it recorded, its usage and cost included. A run still going is refused: stop it first. A run that another run retries is refused too, naming the retries, so a kept retry stays with its card and its pull request: delete the retries first, from the newest back.

### usage

#### edgar usage

```text
edgar usage --from <date> --to <date> [--by day|project|agent|runtime|run|step|model] [--project <slug>] [--zone <zone>] [--cursor <cursor>] [--limit <1-200>]
```

Role: admin.

Shows spend and tokens. Spend is an estimate at API list prices. Dates are `YYYY-MM-DD` calendar days in `--zone` (an IANA zone, UTC by default); the window is 92 days at most. `--project` reads one project. Each row names the step that spent the most in it.

### releases

#### edgar releases

```text
edgar releases --project <slug> [--environment <name>] [--cursor <cursor>] [--limit <1-50>]
```

Role: viewer.

Shows a project's release notes, newest release first: the cards each release shipped, breaking changes first. The default limit is 10.

### logs

#### edgar logs

```text
edgar logs --project <slug> --text <text> [--start <time>] [--end <time>] [--limit <n>] [--source <mount>]
```

Role: viewer.

Searches a project's logs for a text, newest first, through the same search agents use, and prints the entries it found. The window defaults to the last 24 hours and reaches 7 days back at most; `--start` and `--end` are ISO times. A start further back, an end in the future or a limit above 200 is moved, and a note says so. The project searches the mounts its [`[[investigate]]`](configuration.md#investigate) entries read that offer a log search; `--source` picks one of them by its mount id, and the first is the default. A project with none is refused with `error_logs_unmounted`. Each entry's text is redacted of the workspace's secrets. No entries is not proof nothing was logged.

### agents

#### edgar agents

```text
edgar agents [--cursor <name>] [--limit <1-200>]
```

Role: admin.

Lists the workspace's agents, sorted by name. The default limit is 50.

#### edgar agents show

```text
edgar agents show --name <name> [--cursor <cursor>] [--limit <1-200>]
```

Role: admin.

Shows one agent, with a page of the sessions it ran in runs you can see, newest first.

### writes

#### edgar writes resend

```text
edgar writes resend <writeId>
```

Role: operator.

Sends a failed card write-back again. Edgar first looks on the tracker for one that already landed, so it is never posted twice.

### answer

#### edgar answer

```text
edgar answer <questionId> --option-id <id>
edgar answer <questionId> --text <text>
```

Role: operator.

Answers a question a run asked. Give an option, an instruction, or both.

### approve

#### edgar approve

```text
edgar approve <approvalId> --expected-version <n> --decision approve|deny [--reason <text>]
```

Role: operator.

Approves or denies a side effect.

### members

#### edgar members

```text
edgar members [--cursor <cursor>] [--limit <1-200>]
```

Role: viewer.

Lists the members.

#### edgar members role

```text
edgar members role --email <email> --role <viewer|operator|admin>
```

Role: admin.

Gives a member a workspace role. It applies at their next request. An admin cannot change their own role, the last admin keeps theirs (`conflict`), and an email that never signed in is `not_found`. API: `PATCH /v1/members`.

#### edgar members chat

```text
edgar members chat --email <email> --chat-email <email> [--quiet true|false]
```

Role: admin.

Links a member's chat account by the address their chat service knows them by, for a person whose chat address is not the one they signed in with. The chat extension looks up the chat email, sends that account one direct message to confirm the link, and keeps the account's user id and handle on the member. Notices then mention that account and send their direct messages there. The link is in the audit log, with the admin who made it, the chat email and the chat account's user id. With `--quiet true` the chat extension still looks the chat email up and only a found account is linked, but nobody gets the direct message, and the audit entry says it was quiet. An email that never signed in, or a chat email no chat account uses, is `not_found`; no chat extension, or a chat service failure, is `unavailable`. API: `POST /v1/members/chat`.

#### edgar members remove

```text
edgar members remove --email <email>
```

Role: admin.

Takes a member out: their role becomes `none`, their project grants go, and the model keys they stored are retired. It applies at their next request. Leave with `edgar account leave` instead of removing yourself. API: `DELETE /v1/members`.

### invitations

#### edgar invitations

```text
edgar invitations [--cursor <cursor>] [--limit <1-200>]
```

Role: admin.

Lists the invitations still waiting, oldest first, with who sent each and whether it expired. API: `GET /v1/invitations`.

#### edgar invitations send

```text
edgar invitations send --email <email> --role <viewer|operator|admin>
```

Role: admin.

Invites an email for `[access] invitation_days`. Sending again replaces the waiting invitation with a fresh expiry. Someone who is already a member is refused with `conflict`; change their role instead. API: `POST /v1/invitations`.

#### edgar invitations revoke

```text
edgar invitations revoke --email <email>
```

Role: admin.

Revokes the invitation waiting for an email. API: `DELETE /v1/invitations`.

### extensions

#### edgar extensions

```text
edgar extensions [--cursor <cursor>] [--limit <1-200>]
```

Role: admin.

Lists the mounted extensions.

### memories

#### edgar memories search

```text
edgar memories search --q <text> [--project <slug>] [--cursor <cursor>] [--limit <n>]
```

Role: viewer.

Searches project and agent memory.

#### edgar memories capture

```text
edgar memories capture --project <slug> --content <text> [--tags <tag,tag>]
```

Role: operator.

Proposes a memory for a project. `--tags` takes a comma-separated list, or the flag again for each tag.

#### edgar memories accept

```text
edgar memories accept <memoryId>
```

Role: operator.

Accepts a proposed memory.

### config

#### edgar config show

```text
edgar config show
```

Role: admin.

Shows the workspace settings.

#### edgar config preview

```text
edgar config preview --file edgar.toml|edgar.config.ts --base-sha256 <hash> --content <text>
```

Role: admin.

Shows what a change to a settings file would do.

#### edgar config apply

```text
edgar config apply --file edgar.toml|edgar.config.ts --base-sha256 <hash> --content <text>
```

Role: admin.

Applies a change to a settings file. Each setting it changes goes into the audit log before the file is written; when the audit log cannot keep the change, it is refused with `error_settings_unwritable` and the file stays as it was.

### pause

#### edgar pause show

```text
edgar pause show
```

Role: viewer.

Shows whether new work is paused, by whom and why, every card the pause lets start, oldest first, how many new runs wait (the allowed cards' included), and the last pauses.

#### edgar pause

```text
edgar pause --reason <text>
```

Role: admin.

Pauses new work: runs that never started wait, runs under way carry on, nothing is dropped. A deploy during a pause does not start work either: a run waiting on a person at a question the new version no longer asks keeps waiting until you resume. EDGAR also pauses new work by itself, as `the server`, when 4 worker processes crashed within 30 minutes; see [EDGAR self](../guides/edgar-self.md#crash-breaker).

#### edgar pause allow

```text
edgar pause allow --run-id <id>
```

Role: admin.

Adds one card to the cards the open pause lets start, while every other card stays paused: the card of the run you name, in that run's project. Its runs that never started are claimed, its first run, its retries and the runs it starts again; spend caps and a claim hold still apply. A run of that card waiting at a question a new version no longer asks is carried over at once, as without a pause. When triage moves the card to another project, its allowance moves with it and the other cards' allowances stay, so the run the move starts there is claimed too; the audit log records the move of the allowance. When the card's change spans several repositories, the run of each part in another project is claimed too, whether the part started before or after the allow: the card gains the same allowance in that project and keeps its own. The cards allowed before stay allowed, and allowing a card that is allowed already changes nothing (its audit row says so), so you can let a queue of proof runs through a few cards at a time. EDGAR sets no limit on how many cards you allow: every allowed card can run at the same time, up to the workers' free slots, so allow only as many as you mean to run together. Each allow is in the audit log. Refused with `error_work_not_paused` when nothing is paused, `error_run_not_found` for a run that does not exist, and `error_run_without_card` for a run that did not come from a card.

#### edgar pause disallow

```text
edgar pause disallow [--run-id <id>]
```

Role: admin.

With `--run-id`, takes back the card of that run, in that run's project, so the pause holds it again and the other allowed cards stay. Without it, takes back every card, so the pause holds every card again. Resuming new work ends every allowance too. Each disallow is in the audit log, which says whether it took back any card. Refused with `error_work_not_paused` when nothing is paused, and for `--run-id` with `error_run_not_found`, `error_run_without_card`, or `error_card_not_allowed` when the pause does not allow that card in that run's project. It also takes back the card in every project where its runs started a part of a change across repositories. After a card moved to another project, name a run of the card in the project it moved to.

### resume

#### edgar resume

```text
edgar resume
```

Role: admin.

Resumes new work; the runs that waited start in order.

### claims

#### edgar claims status

```text
edgar claims status
```

Role: viewer.

Shows whether claims are held, by whom, since when and why, and how many runs are still claimed or running.

#### edgar claims hold

```text
edgar claims hold [--reason <text>]
```

Role: admin.

Holds claims, as before a deploy: no worker claims a run, not even one under way, and runs already claimed or running carry on until they stop or wait. The hold is kept in the database, so it lasts across worker restarts.

#### edgar claims release

```text
edgar claims release
```

Role: admin.

Releases the claim hold, so workers claim runs again.

### health

#### edgar health

```text
edgar health
```

Role: admin.

Shows the counters that point to trouble without reading the logs: each feeder's last failure with its code and time, the notices that died and the card write-backs that failed in the last 24 hours, the stranded runs whose worker's lease expired, the parked runs, whether claims are held, and the free disk of the runs folder. The public `/health` stays as it is.

### feeds

#### edgar feeds pause

```text
edgar feeds pause <project> <mount> [--reason <text>]
```

Role: admin.

Turns off the feeders of one mount of a project. They are not polled and keep their place, so nothing they would have read is lost. Who paused them, when and why show on the feeder's page in Integrations, and the pause goes in the audit log. API: `POST /v1/projects/<project>/feeds/<mount>/pauses`.

#### edgar feeds resume

```text
edgar feeds resume <project> <mount>
```

Role: admin.

Turns them on again. They are polled at once, from where they stopped. The resume goes in the audit log. API: `POST /v1/projects/<project>/feeds/<mount>/resumptions`.

### run

#### edgar run card

```text
edgar run card <project> <card> [--mount <mount>]
```

Role: admin.

Starts a run for one card now, without waiting for the next poll. `<card>` is the card's id, key (such as `ENG-412` or `acme/web#12`) or link. The project's feeder for that mount reads the card and starts its run as a poll would, so a later poll starts no second run, and a card that has a run already answers with that run's id. `--mount` is needed when the project has feeders on several mounts. The answer waits a few seconds for a worker; when none has read the card yet, it names the request, and the run starts on the worker's next pass. A missing, closed or paused card is refused with its code. The linear, github and vanta feeders can read one card; others cannot yet. A vanta card is a failing test's id or link, with `:<project>` after it when the test fails in several projects. API: `POST /v1/projects/<project>/cards/<card>/runs`.

### cards

#### edgar cards retext

```text
edgar cards retext [--key <key>] [--after <card>] [--dry-run <boolean>]
```

Role: admin.

Gives the open cards EDGAR filed for items that are no cards themselves, such as scanner findings and log incidents, the full text a new filing carries: a line naming where the item came from, then the item's whole text, built from the item of the card's newest run and redacted as a new filing is. It reads each card from its tracker, writes the new description, reads the card back, and keeps what that read answers as the card's newest text and first read, so the next poll counts no edit and starts no run. A card the poll reads while the write is under way waits for it. Before each write the card's kept text and first read are cleared, and they stay cleared when the tracker does not confirm the write or the call fails after it, so the next poll's read becomes the first read and starts nothing; an unconfirmed card is reported `failed` with `error_card_retext_unconfirmed`. A card a poll stores in the moment between clearing and writing is left unwritten, reported `failed` with `error_card_retext_busy`, and looked at again by the next refresh. It leaves a card as it is when the card is closed, no run of EDGAR's holds it, an earlier refresh wrote it, it already says the new words (markdown the tracker added, such as escapes, angle brackets around a link's address or a link whose text is its address, is not a difference; an image the tracker hosts again under its own address is, so a card holding one is left as edited when no poll read it since filing, and written once more with the same words otherwise), or a person edited its title or description; it never changes a title. It starts no run, posts no comment and sends no message, and writes one `card.text_refreshed` entry to the audit log per card written. `--key` names cards by short key, such as `--key ENG-12,ENG-14`; without it every filed card is looked at. `--dry-run true` lists each card with the length of its text now and of the new text, and what would happen, and writes nothing. One call answers within ten seconds and starts no card whose calls could pass that, so a call writes about one card and a dry run reads a few: when cards are left, the answer names the card to pass as `--after` to go on, and an `--after` card that does not exist answers `error_card_after_unknown`. It stops at a tracker's rate limit, and names the card to go on after. The linear tracker can refresh a text; a card on another tracker answers `error_card_retext_unsupported`. API: `POST /v1/cards/retexts`.

### credentials

#### edgar credentials add

```text
edgar credentials add --provider <provider> --kind subscription|api_key
```

Role: viewer.

Stores one of your own model credentials, read from stdin. `<provider>` is the id of a model provider a mounted runtime uses, such as `anthropic` or `openai`; any other id is refused with `error_provider_not_mounted`. See [Member credentials](#member-credentials).

#### edgar credentials list

```text
edgar credentials list
```

Role: viewer.

Lists your own credentials, never their values, with an API key's last four characters. An admin sees only their own too.

#### edgar credentials remove

```text
edgar credentials remove <credentialId>
```

Role: viewer.

Retires one of your own credentials.

#### edgar credentials test

```text
edgar credentials test <credentialId>
```

Role: viewer.

Checks one of your own credentials with one tiny model call, or renews a ChatGPT login, and records what it found.

### workspace

#### edgar workspace keys

```text
edgar workspace keys
```

Role: admin.

Lists the workspace's model keys, one per variable the model proxy reads, with whether `.env` sets each and its last test. Never a value or any part of one. API: `GET /v1/workspace/keys`.

#### edgar workspace keys test

```text
edgar workspace keys test <keyId>
```

Role: admin.

Checks one workspace key, named by its variable such as `OPENAI_API_KEY`, with one tiny model call per value, and keeps what it found until edgard restarts. A key `.env` does not set is refused with `error_workspace_key_unset`. API: `POST /v1/workspace/keys/<keyId>/checks`.

`--expected-version` is the run's version as you last saw it. A stale version is refused, so two people cannot act on the same run at once.

On the local socket, the request comes from the local service account, not a person. It may not answer questions or decide approvals, it may not list, store, test or remove credentials, it has no personal access tokens, and it has no account to name, leave or choose notices for.

### Routes with no command

These routes serve the web console. They have no `edgar` command; call them over HTTP. `GET /v1/doctor` is also the `doctor` tool on `/mcp`.

| Route                                     | Role     | What it does                                                                                                                                               |
| ----------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/runs/:runId/steps/:stepId`       | viewer   | One step of a run, with its latest model requests and its estimated cost.                                                                                  |
| `GET /v1/runs/:runId/screenshots`         | viewer   | The images a run kept as evidence, such as screenshots of its dev stack.                                                                                   |
| `GET /v1/doctor`                          | viewer   | The doctor's checks on the running workspace.                                                                                                              |
| `GET /v1/chat/threads`                    | viewer   | A page of your chat threads, newest activity first.                                                                                                        |
| `GET /v1/chat/threads/:threadId/messages` | viewer   | The messages of one chat thread.                                                                                                                           |
| `POST /v1/chat/messages`                  | operator | Sends a chat message.                                                                                                                                      |
| `GET /v1/tokens`                          | viewer   | Your own personal access tokens, newest first, never their text.                                                                                           |
| `POST /v1/tokens`                         | viewer   | Makes a personal access token for `/mcp` and answers its text once. See [Connect an MCP client](../guides/mcp.md).                                         |
| `POST /v1/tokens/:tokenId/revocations`    | viewer   | Revokes one of your own personal access tokens.                                                                                                            |
| `GET /v1/connections/requests`            | viewer   | Checks an MCP client's OAuth sign-in request for the consent page: the app's name and where it returns you. See [Connect an MCP client](../guides/mcp.md). |
| `POST /v1/connections`                    | viewer   | Allows an MCP client to connect as you, and answers the address that returns it a one-time code.                                                           |
| `GET /v1/audit`                           | admin    | A page of the audit log, newest first: who did what, and when.                                                                                             |
| `GET /v1/feeders/:mountId`                | admin    | One feeder mount and the projects it feeds.                                                                                                                |
| `GET /v1/feeders/:mountId/items`          | admin    | A page of the items one feeder mount brought in.                                                                                                           |
| `GET /v1/errors`                          | admin    | A page of the kinds of error the log feeders brought in.                                                                                                   |

### Member credentials

Every run uses the requester's own subscriptions first (a Claude subscription token or a ChatGPT login), then every other member's, then the workspace's subscriptions, then the requester's own API keys, then the workspace's (see [Environment: model providers](environment.md#model-providers)). `edgar credentials add` reads the value from stdin, never from an argument, so it stays out of your shell history:

```text
claude setup-token                  # prints a Claude subscription token
edgar credentials add --provider anthropic --kind subscription < token.txt
edgar credentials add --provider openai --kind subscription < "$CODEX_HOME/auth.json"
```

- `--provider anthropic --kind subscription` is a Claude subscription token from `claude setup-token`. `--provider openai --kind subscription` is the whole `auth.json` that `codex login` writes after you sign in with ChatGPT (see [Codex: use a ChatGPT plan](../guides/codex.md#use-a-chatgpt-plan)). `--kind api_key` is an API key from the provider's console. An API key, and the subscription of a provider whose subscriptions are not login files, is one value with no spaces or line breaks.
- Settings › Model keys takes the same values: a key or token in one line, and a ChatGPT login as the whole `auth.json` pasted into its text area.
- Before storing it, EDGAR checks the value with one tiny model call. A value the provider refuses is not stored. A value that works but has used up its limit is stored as `limited`. A ChatGPT login is only read, since renewing it would change its refresh token; EDGAR keeps its tokens and account, never an API key the file holds.
- A subscription you store serves every run of the workspace, yours first, before any API key is paid. An API key pays only for the runs you start; it never serves a teammate's run.
- The value is sealed with `EDGAR_SECRET_KEY` and never shown again. `edgar credentials list` shows its id, provider, kind, its state (`active`, `limited`, `broken`) and when a limit ends. An API key also shows its last four characters as its `hint`, so you can tell your keys apart; a subscription, and a key stored before hints existed, has none.
- `edgar credentials test` marks a credential `broken` when the provider refuses it, and `limited` until its reset when it is rate limited. On a ChatGPT login it renews the login and saves the new tokens; a login OpenAI refuses to renew is marked `broken`.
