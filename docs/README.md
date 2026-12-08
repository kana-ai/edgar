# EDGAR documentation

Start with **Get started** to run EDGAR on your laptop. Read **Concepts** to learn how it works. Use **Guides** to connect your tools, and **Reference** to look up a setting, a command or an error.

Every page describes the code as it is today. Anything planned but not built says so plainly.

## Get started

| Page                                    | What it covers                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| [Install](get-started/install.md)       | The tools you need, cloning, and the database.                                     |
| [Quickstart](get-started/quickstart.md) | A workspace, `edgar doctor`, `edgard` and the demo workflow, in about ten minutes. |

## Concepts

| Page                                                     | What it covers                                                               |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Work items and runs](concepts/work-items-and-runs.md)   | The words EDGAR uses, the path of a work item, run states and trust.         |
| [Workflows](concepts/workflows.md)                       | Steps, the `card.to-pr` stages, crash survival, the outbox and money limits. |
| [Extensions](concepts/extensions.md)                     | What an extension declares, its slots and context, and how to mount one.     |
| [Sessions and sandbox](concepts/sessions-and-sandbox.md) | How an agent session runs: the systemd unit, the model proxy and the guard.  |
| [Security model](concepts/security-model.md)             | What EDGAR trusts, what it keeps apart, and what it does not protect.        |
| [Glossary](reference/glossary.md)                        | Every term, in one line each.                                                |

## Guides

| Page                                                                 | What it covers                                                          |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [GitHub](guides/github.md)                                           | Issues as work items, branches and pull requests.                       |
| [Linear](guides/linear.md)                                           | Linear issues as work items.                                            |
| [Slack](guides/slack.md)                                             | Notices, answers, questions and asks in chat.                           |
| [Email](guides/email.md)                                             | The same notices by email, through SendGrid.                            |
| [Claude Code](guides/claude-code.md)                                 | Agent sessions with the Claude Code command line.                       |
| [Claude Agent SDK](guides/claude-sdk.md)                             | Agent sessions in process with the Claude Agent SDK.                    |
| [Codex](guides/codex.md)                                             | Agent sessions with the Codex command line.                             |
| [Google IAP](guides/google-iap.md)                                   | Signing in every request behind Google's identity proxy.                |
| [Connect an MCP client](guides/mcp.md)                               | Any MCP client on EDGAR's tools, with OAuth or a personal access token. |
| [EDGAR self](guides/edgar-self.md)                                   | EDGAR's own failed runs to incidents it can fix.                        |
| [Aikido](guides/aikido.md)                                           | Open security issues as work items.                                     |
| [Vanta](guides/vanta.md)                                             | Failing compliance tests as work items.                                 |
| [UptimeRobot](guides/uptimerobot.md)                                 | Monitors that are down as incidents.                                    |
| [Docker logs](guides/docker.md)                                      | Container logs to incidents.                                            |
| [Screenshots](guides/screenshots.md)                                 | Pictures of the pages a change reaches.                                 |
| [Google Cloud Logging](guides/google-cloud-logging.md)               | Cloud log entries to incidents, and log search for agents.              |
| [Google Cloud Secret Manager](guides/google-cloud-secret-manager.md) | The workspace's secrets, read from Secret Manager.                      |
| [Workflows](guides/workflows.md)                                     | The built-in workflows, their stages and agents.                        |
| [Writing an extension](guides/writing-an-extension.md)               | Your own feeder, tracker or tool, step by step.                         |

## Reference

| Page                                        | What it covers                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| [CLI](reference/cli.md)                     | Every `edgar` command and its exit codes.                                |
| [Configuration](reference/configuration.md) | Every key of `edgar.toml`, `edgar.config.ts`, `AGENT.md` and `SKILL.md`. |
| [Environment](reference/environment.md)     | Every environment variable.                                              |
| [Error codes](reference/errors.md)          | Every error code, what it means, and its fix.                            |
| [Glossary](reference/glossary.md)           | The terms.                                                               |

## Operating

| Page                                      | What it covers                                                        |
| ----------------------------------------- | --------------------------------------------------------------------- |
| [Self-hosting](operating/self-hosting.md) | One Linux machine behind an identity-aware proxy, with systemd units. |
| [Upgrades](operating/upgrades.md)         | Today's manual upgrade steps.                                         |
| [Releasing](operating/releasing.md)       | How a maintainer cuts a release, and what it holds.                   |

## Examples

Worked workspaces live in [examples/](../examples/README.md).

## Contributing

[CONTRIBUTING.md](../CONTRIBUTING.md) explains setup, checks and commits. [AGENTS.md](../AGENTS.md) holds the house rules for coding agents, and [REVIEW.md](../REVIEW.md) the review checklist.
