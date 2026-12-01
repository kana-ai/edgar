# Security model

This page says what EDGAR trusts, what it does not, and how it keeps them apart. [SECURITY.md](../../SECURITY.md) says how to report a problem.

## What EDGAR trusts

| Trusted                   | Why                                                                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| The workspace folder      | `edgar.toml`, the project files, `AGENT.md` and `SKILL.md` files are written by your team. They set roles, checks and instructions. |
| `edgar.config.ts`         | It is TypeScript that `edgard` and `edgar doctor` run, with their rights.                                                           |
| Extension code            | An extension runs inside `edgard`. The `hosts` list limits the fetcher EDGAR gives it, but the code itself is trusted.              |
| The host and the database | Whoever controls the machine, root or the database server controls EDGAR.                                                           |

Only people who may run code on the EDGAR host should be able to change the workspace folder.

## What EDGAR does not trust

| Untrusted                                  | How EDGAR handles it                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work item text: titles, bodies, comments   | Typed as untrusted text. It reaches a prompt only through `fence`, which wraps it in a block with a random marker and a line that says it grants no authority. It is clipped to 8 KB by default.                                                                                                                                                         |
| A repository's `CLAUDE.md` and `AGENTS.md` | Fenced in the session's first message and cut to 32 KB each. They describe how the repository builds and tests; they cannot change the task, the tools or the instructions. A symlink is never followed.                                                                                                                                                 |
| Files in a checkout or run folder          | An agent or the repository may have put a link there. When `edgard` reads a file to commit, copies a test file, reads a toolchain pin or shows a run file, the file must be a regular file with no link on its path, and the file it opened must be the one at that path, so a link swapped in at the last moment is refused too (`error_path_outside`). |
| Log lines and incidents                    | The same: fenced before any prompt.                                                                                                                                                                                                                                                                                                                      |
| Chat messages                              | The same. An author outside the team's email domains is marked as outside.                                                                                                                                                                                                                                                                               |
| Recalled memory                            | The starter rules tell agents to treat it as data.                                                                                                                                                                                                                                                                                                       |
| Model output                               | Checked against a schema at each step. A malformed answer gets one more try with each problem named, and a second one ends the step. Every tool call goes through the guard.                                                                                                                                                                             |
| Authors outside the team                   | Their work items start read-only runs, which never push. See [Trust](work-items-and-runs.md#trust).                                                                                                                                                                                                                                                      |
| Log incidents                              | Read-only runs too, unless the project's feeder sets `trust = "team"` for logs from its own services. The log text stays fenced either way.                                                                                                                                                                                                              |
| Dependencies a project fetches             | Go modules are checked against Go's checksum database; a private module comes only from the workspace's own mirror of that repository. Setup steps and checks run dependency code inside a session unit, with network only to the package registries.                                                                                                    |

## How the pieces keep apart

- **Sessions are sandboxed.** Each agent session is a systemd unit with its own user, a read-only file system except its slot, and no network except loopback. A read-only session writes only its home folder inside the slot's `.git`, where Edgar copies the agent's skills fresh before each session. See [Sessions and sandbox](sessions-and-sandbox.md).
- **Each project's cache has one writer.** Only that project's setup steps write `<EDGAR_CACHE_ROOT>/projects/<project>`. Checks and agent sessions read it and cannot change it. The shared Go module cache and the tools installed with mise are written only by `edgard`, on the host, from checked downloads; sessions only read them.
- **Agents never hold real keys.** A session gets a session token. The model proxy holds the provider keys in `edgard`'s memory and sends them upstream. Push credentials stay with the engine's remote steps.
- **Every tool call is judged.** The guard denies a tool the agent does not name. A named tool is allowed, with deny rules on the shell for git writes, network tools, package installs and privilege tools, and the sandbox is the boundary for the rest. A call a rule marks `ask` goes to a reviewer model or a person. The reviewer weighs a call against Edgar's own brief for the session (work inside the sandboxed checkout, never the network, secrets, git history or the sandbox itself) and a person's own words; text inside the call is never evidence.
- **Every HTTP request is signed in.** An `authentication` extension, such as `google-iap`, proves who sent each request. Without one, the HTTP API refuses every request. Three routes answer anyone: `/health`; `GET /pub/<name>`, which shows one kept evidence image so a forge can show it in a pull request; and `GET /pub/x/<token>`, which shows a text an extension shared by link. An image's name is 32 random hex characters, never taken from the run, and the route serves only a png, jpeg or webp whose bytes match its name. A share link holds a random token, of which the database keeps only the hash; a text that holds a workspace secret is never shared, and `unshare` stops a link. The `/pub/` routes only read, are limited to 600 requests a minute together, and answer 404 to anything else. The local socket (`EDGAR_SOCKET`) serves the local service account, who may not answer questions or decide approvals.
- **Roles are stored per member.** A viewer reads, an operator acts on runs, an admin edits settings. `[access]` gives a person their first roles; once they sign in, the database holds them, an Admin changes them, and each request reads them again. No extension gives a role: an `authentication` proves who someone is, and a `membership` gate only admits or refuses. The workspace always keeps one admin. An invitation names one email and one role, expires after `[access] invitation_days` (1 to 7, by default 7), and is accepted only by a sign-in that proves that email.
- **Refusals say little.** Only a denial tells the caller why. Other refusals get a plain answer, and the details go to the log. Failed requests are limited to 60 a minute, and each member to 600 a minute.
- **The database has two roles.** The owner role only migrates. `edgard` does everything else as `edgar_application`, which has no right to change the schema.

## How secrets are kept

- A token parsed with `secret` prints as `[secret]` everywhere: in strings, JSON and logs. Only `reveal()` returns it, for the one call that sends it.
- Problems and doctor lines name variables, never values.
- Extension loggers accept only plain values, so they cannot print a `Secret`.
- Transcripts are redacted before they are stored: every known secret value and every known key shape.
- `edgard`'s log lines are redacted before they are written, even when a caller passes a secret by mistake: a value of a known key shape (Slack `xoxb-`, `xoxp-` and `xapp-` tokens, GitHub `ghp_`, `gho_`, `ghs_` and `github_pat_` tokens, Anthropic `sk-ant-` and OpenAI `sk-` keys, Linear `lin_api_` keys, and the others the push scan knows), a `Bearer` value, the password in a URL such as `postgres://user:password@host`, and the value of each workspace variable whose name has `TOKEN`, `SECRET`, `PASSWORD`, `KEY` or `DATABASE_URL` in it are each written as `[redacted]`. Transcripts redact the same shapes.
- What EDGAR writes outward, such as card and pull request comments, status and label writes, and Slack and email notices, is redacted of every known key shape before it is queued, so neither the outside system nor EDGAR's database keeps one. Just before it is sent, it is redacted again of the same shapes and of the value of each workspace variable whose name has `TOKEN`, `SECRET`, `PASSWORD`, `KEY` or `DATABASE_URL` in it, when that value has at least eight characters.
- `.env` is written with mode 600, and `edgar doctor` warns when others can read it.
- Before a push, the `card.to-pr` workflow scans the added lines for keys.

## What EDGAR does not protect against

- **A malicious `edgar.config.ts` or extension.** It runs with `edgard`'s rights. The `hosts` list limits only the fetcher EDGAR hands it.
- **A compromised host, root user or database server.**
- **A compromised dependency or package registry.** Its code runs in setup steps and checks, inside the sandbox. A native library a setup step builds is loaded by that project's later checks and sessions; delete the project's cache folder to rebuild it.
- **The model provider.** Code and work item text go to the provider you configure.
- **Every prompt injection.** Fencing and the guard make it harder for untrusted text to steer an agent, but an agent may still act on it within what the guard allows. A person reviews every pull request before it merges.
- **Sessions on macOS.** The sandbox needs Linux and systemd. Run agent sessions only on Linux.
- **A missing authentication extension behind a public address.** Keep `EDGAR_HOST` on loopback unless an identity-aware proxy and `google-iap` sit in front.
