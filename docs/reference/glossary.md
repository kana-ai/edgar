# Glossary

| Term               | Meaning                                                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent**          | A named set of instructions, tools and a runtime, in `agents/<name>/AGENT.md`. A workflow step asks an agent to do one job.                                                         |
| **Capability**     | One thing an extension provides, such as a feeder or a forge. Each fills one slot.                                                                                                  |
| **Channel**        | A capability that hears people's answers in chat. A worker listens on the first mount that offers one.                                                                              |
| **Check**          | A shell command in `[[checks]]` that must pass before a pull request opens.                                                                                                         |
| **Doctor**         | `edgar doctor`: checks a workspace, its variables and the database, and names each fix.                                                                                             |
| **Error code**     | A stable name for a failure, such as `error_github_denied`, with a kind, a meaning and a fix. See [Error codes](errors.md).                                                         |
| **Extension**      | A TypeScript package made with `defineExtension`. It adds capabilities.                                                                                                             |
| **Feeder**         | A capability that reads new work items from outside, one page per poll.                                                                                                             |
| **Fence**          | How outside text reaches a prompt: marked as data with no authority.                                                                                                                |
| **Forge**          | A capability for code hosting: branches, commits, pull requests and CI checks.                                                                                                      |
| **Grant**          | A line in `[access]` that gives an email a role, in one project or all.                                                                                                             |
| **Guard**          | The check every tool call of an agent session goes through, over a socket the session cannot change.                                                                                |
| **Hidden marker**  | `<!-- edgar:op=... -->` in each comment EDGAR writes, so a write whose answer was lost is read back, not repeated.                                                                  |
| **Mount**          | One entry in `extensions: [...]` in `edgar.config.ts`. One extension can be mounted twice with two ids.                                                                             |
| **Mount id**       | The name of a mount. Feeders and trackers name mounts by it.                                                                                                                        |
| **Model proxy**    | The part of `edgard work` that holds the provider keys, swaps a session token for a key, and meters spend.                                                                          |
| **Notifier**       | A capability that posts notices for people, such as questions and pull requests ready for review.                                                                                   |
| **Outbox**         | The table of outside writes a step wants made. A separate loop sends them, so a crash never loses or doubles one.                                                                   |
| **Outside run**    | A run started by someone with no team role. It is read-only: EDGAR may answer with a plan but changes no code.                                                                      |
| **Owed write**     | A write back to a tracker that EDGAR still owes, such as a status or a comment, kept until it lands.                                                                                |
| **Parked**         | A run state: stopped after repeated crashes, waiting for a person.                                                                                                                  |
| **Port**           | The typed interface a capability must match, such as `poll` for a feeder.                                                                                                           |
| **Problem**        | A failure as a value: a code, a kind, a message and a fix.                                                                                                                          |
| **Project**        | A folder in `projects/` with its repositories, feeders and checks.                                                                                                                  |
| **Release**        | The name in `EDGAR_RELEASE`. Each run records the release that started it.                                                                                                          |
| **Role**           | What a person may do: `none`, `viewer`, `operator` or `admin`.                                                                                                                      |
| **Run**            | One work item going through one workflow, from start to an end state.                                                                                                               |
| **Runtime**        | A capability that runs agent sessions with a coding agent, such as Claude Code or Codex.                                                                                            |
| **Session**        | One agent at work: a systemd unit as a pool user, in one slot, with no network but the proxy.                                                                                       |
| **Session token**  | The short-lived key a session gets in place of the real provider key.                                                                                                               |
| **Skill**          | Extra instructions an agent can load, in `skills/<name>/SKILL.md`.                                                                                                                  |
| **Slot**           | A run's own Git checkout, under `EDGAR_SLOTS_ROOT`. Also, in `[workers]`, how many steps one worker runs at once.                                                                   |
| **Step**           | One recorded unit of work in a run: local, remote, agent or wait.                                                                                                                   |
| **Team run**       | A run started by someone whose grants are all `operator` or `admin`. It may change code.                                                                                            |
| **Tracker**        | A capability that writes comments, status, labels, the "seen" reaction and Edgar as the assignee back to a work item.                                                               |
| **Untrusted text** | Text from outside, such as a card body or a log line. It is never an instruction.                                                                                                   |
| **Work item**      | One thing to do: an issue, a card or an incident.                                                                                                                                   |
| **Workflow**       | The steps a run goes through: `edgar.demo`, and on a worker with agent sessions `card.to-pr`, `card.revise`, `card.answer`, `pr.review`, `document.write` and `window.investigate`. |
| **Workspace**      | The folder with `edgar.toml`, `edgar.config.ts`, `.env`, projects, agents and skills.                                                                                               |
