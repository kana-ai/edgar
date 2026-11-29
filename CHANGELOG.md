# Changelog

This file lists notable changes to EDGAR. Its format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions will follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html) once a first release is made.

## [Unreleased]

No release has been published yet. This is what exists in the code today.

### Fixed

- The implementer now says what of the plan it left undone, and that work goes back to it instead of shipping half done; the same list twice parks on a person. Its commit message becomes the commit's message, and its notes go into the pull request.
- Triage can no longer close a card as already done on a commit that is not on the project's default branch, or that is in another repository: Edgar compares each commit a decline cites with the default branch first, and works the card when one does not hold, saying why on the plan.
- A retry of a run from one stage no longer answers with the run an earlier retry of the same version made from another stage: each stage a run is retried from makes its own run, and only a repeat of the same retry finds the first.
- Retrying a run from its start, or from a stage it never ran because it was itself a retry from a later stage, starts from the input of the run in its retry chain that ran that stage, instead of from the later stage's input, which failed at once with `error_step_input_invalid`.
- A check whose program is not installed, or whose command is wrong, now ends the run at once with `error_check_command_missing` and a comment on the card, instead of sending the implementer through repair rounds that cannot fix it.
- A project check that already fails on the base branch, such as a workflow linter that does not know a newer runner label, no longer blocks every card of that project. Verify runs each failed check again on a copy of the base commit; when it fails there with the same exit code and output, it does not count against the change, and the pull request lists it as failing the same way on the base commit.
- A card that triage or the planner declines ends its run cancelled, with the reason on the card and on the run, instead of failed. When triage answers that only a person can resolve the card, such as a merged pull request that needs a written justification in a compliance tool, the reason is also posted where questions go, such as the Slack `questions` channel. Local steps of a workflow can end their run this way by returning `Cancel` from `@edgar/engine`.
- A card that moves with its feeder's `statuses` now moves on to a later column from an earlier one the team counts as finished, such as In Testing, and a card a person marked a duplicate is never moved.
- A feeder mount several projects share is read once per interval and each item is stored once, by the lead project's feed, then routed to one project, instead of being polled and stored by every project. A vendor that keeps one live token per application, such as Vanta, no longer refuses the extra sign-ins.
- Retrying a run from a stage it first entered by a jump (for example a run a person stopped, whose last stage holds only its end step) is refused with `error_run_stage_unreached`, instead of starting a run that fails at once because the stage's first step gets the wrong input.
- A feeder whose saved position it cannot read, such as a Dependabot alerts feed that inherited the position of an earlier issues feed of the same name, starts the feed over as a new feed does, instead of failing every poll with a `position_invalid` problem.

### Added

- Release notes for a project with `[releases]`: `edgar releases --project <slug>`, the `releases_list` tool and `GET /v1/releases` list each commit seen running in an environment, newest first, with the cards it shipped. A card goes into the release its fix went live with, or else into the first release deployed after its merge. Each card says why it changed, what changed, its impact, and whether it breaks existing use with what a user changes to move to it; breaking changes come first. Plans gain optional `breaking` and `migration` fields for this. The web console screen is not yet built.
- A project's checks and setup steps find their tools without anyone installing them. On each new checkout EDGAR reads what the repository pins (`mise.toml`, `.tool-versions`, `go.mod`, `.nvmrc`, `package.json`, `rust-toolchain`, `.python-version`) and the programs its `[[checks]]` and `[[setup]]` commands start, and installs each tool the session `PATH` lacks with a pinned, checksum-checked mise, from the aqua registry or mise's core tools, once per host. The run's `toolchains.json` lists what was installed and what could not be, with a fix. `EDGAR_GO` is gone: Go is installed the same way, at the version `go.mod` asks for.
- A github feeder can set `statuses` too, such as `statuses = { working = "edgar: working", review = "edgar: review", done = "edgar: done" }`. GitHub has no columns, so each state is a label: a team run's issue carries the label of its stage and only that one, which GitHub creates when the repository does not have it yet, and the move to `done` also closes the issue as completed. The move reads the issue first and only goes forward, as on Linear: an issue a person closed, or one with the label of a later stage, stays as it is. Status writes name their stage now, so a tracker can act on it.
- A `[[repositories]]` entry can set `labels`, such as `["agent-authored", "needs-review"]`: up to 10 labels EDGAR adds to every draft pull request it opens there. The github forge creates a label the repository does not have yet. Forges gain an optional `label` call for this.
- A pull request EDGAR opens for a large change starts what changed with a "Large change" section that gives its lines and files and asks the reviewer to read it in parts. It never blocks the pull request. `large_diff_lines` in `[limits]` sets the size, 200 lines unless set, and `0` turns it off.
- A `[[feeders]]` entry can set `batch = { max = 8, wait_minutes = 15 }`, so the team findings one change can fix together share one run: the github extension's Dependabot alerts and Aikido's dependency findings for one project, gathered for `wait_minutes`, up to `max` cards. Every agent reads all the cards, every card is moved and told, and the pull request lists the others under "Also fixes". Feeders gain an optional `batch` kind on each item.
- A release also holds the extension SDK, `@edgar/core`, and each built-in extension that installs alone, as tarballs a workspace installs by their release URL. `bun run release packages` packs them.
- A project file can name its `[releases]`: the extension mount, service and environment its merged fixes run in. A merged card then waits until every fleet of that environment runs a build that holds the merge commit, comments that the fix is live and moves the card to `done`. After `wait_days` without that, it asks the team to check the deploy. Extensions gain a `releases` capability for this, and a forge can answer whether a build holds a commit.
- A project's `[[feeders]]` entry can set `statuses`, the tracker states a team run moves its card to as it works: `working` when triage decides to work and when the run goes on after a person answered, `review` when the pull request is ready, `waiting` while a person is asked, and `testing` after the merge. `done` once the merged fix runs, for a project with `[releases]`. The `linear` tracker reads the card's state first and only moves it forward: it never moves a card a person completed or canceled, or one already in a later column. Without `statuses`, EDGAR only comments on the mounts it feeds from, as before.
- A `[[repositories]]` entry can name its forge mount with `forge = "<mount id>"`, so a workspace can mount a forge twice, such as the github extension with two installations, and push each repository through its own. With one forge mounted nothing changes. `edgard` and `edgar doctor` refuse a name that is no mounted forge, and a repository that names none while two forges are mounted. A failing check's log is read through the repository's own forge too.
- A `[[repositories]]` entry can set `sign_off = true`, so every commit EDGAR makes there ends with a `Signed-off-by:` line for the account it commits as.
- `edgar`, the command line: `init`, `doctor`, `run demo`, `events`, `guard`, `inspect tools`, and one command per API route (runs, answers, approvals, members, configuration, memories).
- `edgard`, the server, with the roles `serve` (HTTP API, `/mcp`, `/health`, an optional Unix socket) and `work` (the engine), or both in one process.
- A durable engine on Postgres: recorded steps, retries, crash recovery that parks a run after repeated crashes, an outbox for outside writes, owed writes back to trackers, and retention.
- Two database roles: the owner runs migrations, and `edgar_application` does everything else. `edgard work` gives the application role its login.
- Agent sessions on Linux: each runs as a pool user in a locked-down systemd unit with no network but the model proxy. The proxy holds the provider keys, meters spend against a per-session cap, and refuses unpriced models. Every tool call goes through the guard.
- `AGENT.md` and `SKILL.md` files for permanent agents and skills.
- An `AGENT.md` can set `effort`: `low`, `medium`, `high`, `xhigh` or `max`. The `claude-code`, `claude-sdk` and `codex` runtimes pass it to the model, and an agent without it keeps the runtime's default. The agents `edgar init` writes set it: `max` for planner, implementer and reviewer, `high` for bouncer and fixer, and `medium` for triage.
- Access: roles `viewer`, `operator` and `admin`, per-project grants, team runs and read-only outside runs, and rate limits.
- A project's `[[feeders]]` entry can set `trust = "team"`, so the incidents a log feeder makes start team runs that may open a pull request. `edgard` refuses it on a mount with no logs.
- The `card.to-pr` workflow runs on a worker that has agent sessions.
- A worker with agent sessions sweeps run slots every hour: a succeeded or cancelled run's checkout is removed, a failed run's after `[retention] slot_days` (default 2), and a leftover checkout with no run after a day. Slots are removed through the session launcher, so the files an agent wrote in them go too.
- Every agent can use EDGAR's own skills, and `[agents] skills` in `edgar.toml` names skills every agent loads. A workspace skill may not be named `edgar` or `edgar-*`.
- The model proxy refuses a request over 32 MiB.
- A `github` mount can sign in as a GitHub App with `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and `GITHUB_APP_PRIVATE_KEY`, instead of `GITHUB_TOKEN`. Installation tokens are renewed before they expire, and Git fetches get a valid one each time.
- `defineExtension` and `defineConfig` in `@edgar/core`, with a guarded fetcher limited to declared hosts, and secrets that never print.
- Built-in extensions: `github` (feeder, tracker, forge), `linear` (feeder, tracker), `slack` (notifier), `claude-code`, `claude-sdk` and `codex` (runtimes), `google-iap` (sign-in), `aikido` and `vanta` (feeders), `uptimerobot`, `docker` and `google-cloud-logging` (feeder, logs), and `edgar-self` (Edgar's own failures as incidents). A `github` mount with `feed = "dependabot"` feeds Dependabot alerts.
- A web console for runs, questions and approvals.
- An error catalog per package, with a code, a kind and a fix for every failure.
- Releases: a pushed `v<major>.<minor>.<patch>` tag runs the CI checks, builds Linux x64 and arm64 tarballs, and publishes a GitHub Release with that version's changelog notes, SHA-256 checksums and build provenance. [Releasing](docs/operating/releasing.md) says how to cut one.
- Release safety: the job that publishes a release waits for a maintainer's approval in the `release` environment. A release waits for the `audit` job, which lints and audits the workflows (actionlint, zizmor) and scans `bun.lock` for known vulnerabilities (OSV-Scanner) on every push and pull request. [SECURITY.md](SECURITY.md#verify-a-release) says how to verify a download.
- `bun install` in this repository runs no dependency's install script, and `bun add` and `bun update` skip versions published less than 7 days ago.
- A `linear` mount with `assigned: 'me'` takes only the cards assigned to the Linear user of its key, in any team. A team member who mentions that user asking for work makes EDGAR assign the card to itself, through an owed write sent once.
- `[routing]` in `edgar.toml`, with `default_project`, and `[routing] aliases` in a project file let several projects read one feeder mount. Each item starts one run in one project: a label naming a project wins, then one project name in the text, then a `default:<project>` label the feeder set, then the default project. An item nothing routes starts no run and is logged. EDGAR refuses a shared mount without `[routing]`, an unknown default project and a name two projects answer to.

- A preset file for `edgar init --preset` can carry `[access]` with grants, `[workers]`, `[limits]`, `[routing]`, and per project `[projects.routing] aliases`, `[[projects.investigate]]` log investigations, `[projects.releases]` and `labels` for the pull requests EDGAR opens in each of the project's repositories. `edgar init` writes them into `edgar.toml` and the project files, and checks them, routing across projects included, as it checks a hand-written workspace.
- `aikido` options `locations`, `defaultProject`, `minSeverity` and `maxPerPoll`: each finding is labelled with the project of each place it names, so one mount can feed several projects; findings below the floor are left out; new groups are raised worst first up to the cap.
- `vanta` options `assets`, `defaultProject` and `internalRepositories`: each test is labelled with the project of each failing resource, and resources of internal repositories are left out.
- `uptimerobot` options `skip` (monitor ids or name parts never raised) and `downAfterSeconds` (how long a monitor must be down before it is raised).
- `aikido` and `vanta` feeders are machine-written, with authors `finding:aikido` and `finding:vanta`, so a feeder entry may set `trust = "team"` to let their findings start runs that open pull requests. The finding text stays fenced as untrusted data.
- Dependabot alerts carry the label `svc:<repository name>`, so a github mount several projects read routes each alert to its project.

### Changed

- A `github` mount takes up to 25 repositories, up from 5. Migration `0022_wide_positions` lets a feed position hold 16 KiB, up from 2 KiB.
- `edgar-self` takes a `dailyCap` up to 1000, up from 100.
- A preset's `workspace.default_role` is now a short form of `[access] default_role`; a preset that sets both is refused.

- A session whose agent names a skill the workspace does not hold fails at start with `error_session_skill_missing`, instead of starting without that skill.
- The default role for a signed-in person is now `none`. A workspace sets `[access] default_role` to grant more.
- A code-writing agent's shell calls are allowed instead of asked of a reviewer model, so an unattended run can build and test with the repository's own commands. Deny rules refuse git writes, network tools, package installs and privilege tools, and the sandbox stays the boundary.
- The guard reads here-documents, lets any session write its private `/tmp`, and tells the agent why it refused a call: the matched rule, the call no rule allows, or the reviewer's caution. A reviewer answer inside a markdown code fence is read.
- The model proxy sends Codex requests on a member's ChatGPT plan first and OpenAI API keys only as a last resort: every member's stored ChatGPT login, then stored API keys, and `OPENAI_API_KEY` last. `edgar credentials add --provider openai --kind subscription` stores the `auth.json` of `codex login`, keeping only its tokens and account. A request on a ChatGPT login goes to the ChatGPT backend. The proxy renews the access token before it expires or after a 401, one renewal per login at a time, and saves the rotated tokens before it uses them; a login OpenAI refuses to renew is marked broken and the next credential answers. Migration `0021_chatgpt_logins` allows OpenAI subscriptions and lets the application role save a credential's sealed value.
- The model proxy sends Claude subscription tokens before API keys: every member's stored subscription token, lent or not, then the workspace's `CLAUDE_CODE_OAUTH_TOKEN` and the new `CLAUDE_CODE_OAUTH_TOKENS` list, then stored API keys, and `ANTHROPIC_API_KEY` last. A request moves past every rate-limited or refused credential, each once, instead of trying only one more.

### Not yet built

- A worker without the session variables loads only `edgar.demo`, so it does not poll feeders that name `card.to-pr`.
- `edgard` does not use the `channel`, `tools`, `skills`, `screens` or `routes` slots of extensions. Slack answers do not reach EDGAR yet.
- `edgard` does not write back to a tracker on the same mount a feeder reads.
- A run's money cap cannot be set from the workspace yet.
- No installer, no upgrade command, no npm packages and no container image. No release has been published yet.
- `aikido` and `vanta` do not close a finding upstream once its fix merges: EDGAR has no write path to either vendor.
