# Sessions and sandbox

An agent step runs a coding agent in a **session**. Each session is a sandboxed process on a Linux worker. This page explains what a session can and cannot do.

Sessions need Linux with systemd. Without the six session variables (see [Environment](../reference/environment.md#edgard)), a worker runs every step except agent steps.

## The parts

| Part            | What it does                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Slot**        | A fresh Git checkout of the repository for one run, cloned from a local mirror.                                                                |
| **Runtime**     | The coding agent: `claude-code`, `claude-sdk` or `codex`, from an extension.                                                                   |
| **Launcher**    | `/usr/local/sbin/edgar-session-run`, a root-owned script. `edgard` calls it through `sudo`. It starts the session as a transient systemd unit. |
| **Guard**       | Checks every tool call before it runs, over a socket in a folder only agent sessions enter.                                                    |
| **Model proxy** | A server on loopback that forwards model calls to the provider with the real key, and meters the spend.                                        |

The launcher, its systemd slice and its sudoers lines are in `packages/runtime/host/`, with the stack helper `edgar-stack-run`, which runs a project's dev stack for a run with Docker Compose on rootless Docker, as a dedicated stack user and never as root (see [`[stack]`](../reference/configuration.md#stack)). Sessions and checks never reach Docker; only `edgard` calls the helper, and the stack's services reach them on loopback. While a session runs, the files it may write belong to its agent user: its home's content and, when it may write the slot, the whole working tree, tracked files included. So a build or an install can do there all it would do in a developer's checkout, such as make a tracked script executable or set a file's time. The slot folder, `.git` and the home folder stay `edgard`'s. Once the unit stops, the launcher gives those files back to `edgard`'s user, which then commits, scans and resets the checkout as its own. The launcher also removes a finished run's slot (`edgar-session-run remove <run-id>`), since a session cut off before the launcher gave its files back leaves them with its agent user, and `edgard` cannot delete them itself.

## What the sandbox enforces

The launcher sets these systemd properties on every session unit:

| Property                                                  | Effect                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `User`                                                    | The session runs as a free user from a pool of agent users. Two sessions never share a user, and none can read `edgard`'s secrets.                                                                                                                                                                                                                                                                                    |
| `ProtectSystem=strict`, `ReadWritePaths`, `ReadOnlyPaths` | The whole file system is read-only except the slot (and only its working tree, not `.git`) and the session's home. A read-only session cannot write the slot at all. A project setup step, which reads the slot, may also write its project's cache folder under `CACHE_ROOT`. Each [protected](../reference/configuration.md#project) path that exists in the slot is read-only too.                                 |
| `ProtectHome=yes`, `PrivateTmp=yes`                       | No access to home folders. A private `/tmp` and `/var/tmp`; Codex keeps its state in that `/var/tmp`, since the session home is shared by every session of the run, each of which may run as another agent user.                                                                                                                                                                                                      |
| `ProtectProc=invisible`, `ProcSubset=pid`                 | The session cannot see other processes.                                                                                                                                                                                                                                                                                                                                                                               |
| `NoNewPrivileges=yes`                                     | No `sudo`, no setuid programs.                                                                                                                                                                                                                                                                                                                                                                                        |
| `IPAddressAllow=localhost`, `IPAddressDeny=any`           | **No network** except loopback, where the model proxy and the registry tunnel listen. The tunnel lets package managers reach their registries.                                                                                                                                                                                                                                                                        |
| `StopPropagatedFrom`, `After`                             | The session stops whenever the `edgard` service that started it stops or restarts, before that service starts again, so no session outlives its worker. The launcher reads the service from its own cgroup, never from its caller, and refuses to start a session when `edgard` does not run in a service of the system manager, in `system.slice` or a slice whose name starts with `edgar`, named `edgar*.service`. |
| `MemoryMax`, `TasksMax`, `RuntimeMaxSec`                  | 6 GiB of memory, 1024 tasks and 4 hours, at most. A project check gets the same memory and tasks and 1 hour, or its `timeout_seconds`.                                                                                                                                                                                                                                                                                |

A program an evidence provider runs may ask for no network at all, which EDGAR passes to the launcher as `--no-network`. Its unit then gets two more properties: `PrivateNetwork=yes`, so it has a loopback of its own and reaches no port of the host and no registry, and `TemporaryFileSystem=/run:ro`, so `/run` is empty. Two such units can listen on the same port. The launcher checks inside the unit that the host gave both, and starts no command where it did not. No session, setup step or check runs in this mode. See [Programs in the sandbox](extensions.md#programs-in-the-sandbox).

All sessions run in `edgar-sessions.slice`, which caps them together. A host that cannot enforce a property is refused; `StopPropagatedFrom` needs systemd 249 or later. A host that cannot take the network away, or whose installed launcher is too old to know `--no-network`, is refused only for such a unit. systemd 254 or later is recommended: there, the automatic restart of a worker after a crash also stops its sessions. On 249 to 253, add `ExecStopPost=+/usr/bin/systemctl stop edgar-sessions.slice` to the worker unit, which stops every session on the host whenever a worker stops.

## What a session sees

A session starts with an empty environment. It gets a fixed `PATH`, a home folder inside the slot's `.git`, the proxy's address, and a **session token** in place of every API key. The real keys stay in `edgard`'s memory. A run whose project names a [slot environment](../reference/configuration.md#slot_environment) also gets that environment's variables, under EDGAR's own, which they never replace. See [Environment](../reference/environment.md#inside-an-agent-session).

The agent's skills are copied into `skills/<name>/` in that home before the session starts, since the session cannot see the workspace. Each new session copies them again, so a change a session makes to a copy does not reach the next one. A skill the agent names that the workspace does not hold stops the session before anything is copied, with `error_session_skill_missing`.

When the host puts [`edgar code`](../reference/cli.md#edgar-code) on the session's `PATH`, a session can call it read-only through its shell, on any runtime, to outline a file, print one function whole or print several line ranges in one call, instead of reading a large file slice by slice.

The first message of a new session holds the repository's guidance: the `CLAUDE.md` and `AGENTS.md` at the root of the checkout, each fenced as untrusted text and cut to 32 KB. A missing file, a symlink or anything but a plain file is left out. When the guidance would make the message too long for the command line, EDGAR cuts the guidance, never the message, and says so in one line. A resumed session gets no second copy. A runtime that cannot resume, such as Codex, opens a session left open by a crash or a restart again from the start, with the guidance, and the step sends its task again. So does any runtime when a restart stopped the session before the model said anything, since the runtime may not have saved a conversation yet: the step closes that session and opens a new one with its task. The same happens when the runtime answers a resume that it no longer has the session's conversation, as Claude Code does with "No conversation found" (`error_runtime_conversation_lost`). When a resumed session ends its turn without a reply, which a model can do after the notice that the session was interrupted, the step asks it once more in the same conversation for its final reply, so the work before the restart is kept. Codex reads `AGENTS.md` itself, so a Codex session gets only `CLAUDE.md`.

Git runs with no system or global config. Slots are cloned with no hooks, no fsmonitor and no filters from outside the repository, so a config the agent writes cannot turn them back on.

## The model proxy

- A session calls the proxy with its session token. The proxy checks the token, then sends the call to the provider with the real key.
- The proxy reads `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKENS`, `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` from the workspace environment, and members' stored credentials when `EDGAR_SECRET_KEY` is set. It sends subscriptions (Claude subscription tokens and members' ChatGPT logins; every member's serves every run, the requester's first) before API keys, and a member's API key only for the runs that member starts (see [Environment: model providers](../reference/environment.md#model-providers)), holds every credential in memory and never prints one.
- It records each request's tokens and cost against the run. It refuses a call to a model with no price, which `edgar doctor` checks for each model an agent names, and a call once the session has reached its spend cap.
- When the session ends, its token is revoked.

## The guard

Every tool call goes to the guard before it runs. Claude Code reaches it through a `PreToolUse` hook that runs `edgar guard`.

Claude Code also protects some files itself, and asks a person before it edits one. Nobody is there to answer in a session, so EDGAR answers for the files it knows. Once the guard allowed the edit, a session may change a Markdown note under a `.claude` folder of its checkout, such as a skill. Settings, hooks and every other file Claude Code protects stay as they are. The check follows links, so a note that is really another file is refused. A person still reviews the change in the pull request, and a project can keep its notes to people with its `protected` paths.

- Each session has permission rules. Deny beats ask beats allow, and a call that no allow covers is denied. An unknown tool is refused.
- Every tool an agent names is allowed, shell included, so an agent can build, test and lint the repository with its own commands. The sandbox is the boundary.
- Each shell tool also has deny rules: git commands that write history, the index, remotes or configuration, or fetch (`push`, `commit`, `reset`, `checkout`, `fetch` and the like; `status`, `diff`, `log`, `show`, `blame` and `ls-files` stay allowed), network tools such as `curl`, `wget` and `ssh`, package installs (`npm`, `pnpm`, `yarn` and `bun` `install` or `add`, `pip install`, `go get`, `go install`, `cargo install`, `gem install`, and system package managers), which would download or write outside the slot, and privilege tools such as `sudo`, `systemctl`, `mount` and `chown`. A rule matches words, so a command run through another program, such as `sh -c` or a script, is not seen; the sandbox still stops it.
- Shell commands are parsed before they are judged, so a command hidden inside another is seen. Leading variable assignments are skipped, so `A=1 git push` is read as `git push`.
- A here-document (`<<EOF`, `<<'EOF'`, `<<-EOF`) is data, and only the command line around it is judged. An unquoted one whose body runs `$( )` or backticks is refused; quote its delimiter.
- A redirect writes a file in the slot, unless its target is a plain path under `/tmp`, which is private to the session.
- A project's own checks are allowed as they are, with no deny rule and no reviewer: a shell command equal to the `run` of one of the project's `[[checks]]`, or to `cd <folder> && ` and that `run`, from an agent whose shell tool is allowed. The folder is the run's checkout, or, for a check with a `cwd`, that `cwd` as written, in single quotes, or under the run's checkout, such as `cd web && npm test`. So a check's own `npm ci` is never refused as an install. Any other command is judged as usual, even one that only adds to a check's command.
- An `ask` call goes to a reviewer: a read-only call to a different model than the agent's. A clear answer allows the call. Anything else asks a person, or denies when no person is there. No built-in rule asks today.
- A refused call tells the agent why: the deny rule that matched and its reason, the call no rule allows, or the reviewer's caution. The `tool decided` log line carries the same reason, and each denial is also written to the session's transcript in the step's journal, as a `tool.decided` event with its reason.
- Input the guard cannot read is denied.

## Tools of extensions

An extension may offer read tools, such as a lookup at a vendor. A session holds one when its `AGENT.md` names it, its run's mode lists it (see [`[modes]`](../reference/configuration.md#modes)), and its runtime can offer it. Claude Code and the Claude Agent SDK can. On another runtime the session starts without these tools, and the log names the ones left out.

- The tool runs in `edgard`, so its credential never enters the session. The session reaches it through its guard's socket, by `edgar tools`, the only MCP server it has.
- A session proves itself with its own session token, so no other session can use its tools. The guard then judges each call, as any other call.
- A session makes at most 30 of these calls each time it is opened. Each one has 20 seconds, and answers at most 32 KiB, cut with a mark.
- A call whose input holds a workspace secret of eight characters or more, the session token or the shape of a known key is refused. The answer is redacted the same way, and fenced as data that grants no authority.
- `edgard` logs `tool call ended` for each call: the tool, its outcome, its size, its time and a hash of its input, never the input or the answer.

## What is recorded

Every model and tool turn is written to the session's transcript in Postgres. Each value is redacted first: every known secret value, and every known key shape. Tool output over the size limit is written to a file in the run's folder, and only its path and hash go in the transcript.

## The checkout's history

A sandbox states whether it protects a checkout's history: whether sessions and checks can neither write the checkout's git metadata nor run git that changes it. The session unit sandbox above does, since it mounts the slot's `.git` read-only in every session and check that writes the slot, and the whole slot read-only in every other. Only then does EDGAR trust the commits it keeps in the checkout under its saved ref: `card.to-pr` saves each review round there as its own commit, pushes them as the pull request's history, and lets a retry go on in the checkout of the run it retried, which EDGAR puts back at the commit the retry starts from before the retry's first step. A sandbox that does not state it is taken not to protect the history: the push then sends the change as one scanned commit, and a retry gets a fresh checkout.

## What happens to code

An agent changes code only in its slot. It never pushes. The engine's remote steps push the branch and open the pull request, with credentials the agent never sees. Before the `card.to-pr` workflow pushes, EDGAR scans the added lines of the diff for key shapes and stored secret values. It refuses the push when it finds one, or when it cannot scan the diff to its end.
