# Configuration

A workspace has three kinds of settings files:

| File                         | Format     | What it holds                                                                                                                                                                                                                                                         |
| ---------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edgar.toml`                 | TOML       | The workspace: its name and title, projects, database variables, server port, access, workers, retention, run limits, reminders, the skills every agent loads, how a shared feeder mount routes items, the scripts project checks call, workflow knobs and run modes. |
| `projects/<name>/edgar.toml` | TOML       | One project: its repositories, its feeders, its setup steps, its checks, the aliases items name it by, and its notices, stages, approvals, investigations, releases and dev stack.                                                                                    |
| `edgar.config.ts`            | TypeScript | The extensions the workspace mounts, with their options.                                                                                                                                                                                                              |

Agents and skills are Markdown files: `agents/<name>/AGENT.md` and `skills/<name>/SKILL.md`. See [Agents and skills](#agents-and-skills).

EDGAR refuses an unknown key in a TOML file and names it. Run `edgar doctor` after each change.

The schemas are in `packages/configuration/src/schema/files.ts`. When this page and that file disagree, the file is right.

## edgar.toml

```toml
[workspace]
name = "acme"
projects = ["api", "web"]

[database]
url_variable = "EDGAR_DATABASE_URL"
application_url_variable = "EDGAR_APPLICATION_DATABASE_URL"

[server]
port = 4100

[access]
default_role = "none"

[[access.grants]]
email = "ada@example.com"
role = "admin"

[[access.grants]]
email = "grace@example.com"
role = "operator"
project = "api"
github_id = 583231

[workers]
processes = "auto"
slots = 1

[retention]
days = 90
slot_days = 2

[limits]
max_attempts = 3
max_repairs = 3
ci_wait_minutes = 30
prs_per_hour = 10
prs_per_day = 40
triage_concurrency = 3
review_passes = 3
large_diff_lines = 200
min_free_disk_gb = 2

[reminders]
enabled = true
first_after = "1h"
every = "4h"
quiet = "20:00-08:00"

[agents]
skills = ["standards"]

[routing]
default_project = "api"

[checks]
scripts = "bin"

[workflows."card.to-pr"]
review_growth_ratio = 1.5
review_extra_files = 2
bounce_without_findings = true
bounce_reads_first = false
full_first_review = false

[modes]
reviewer = ["fs.read", "fs.search", "shell.readonly"]
```

### [workspace]

| Key        | Type          | Default  | Meaning                                                                                                                |
| ---------- | ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `name`     | text          | required | The workspace name: lowercase letters, digits and dashes, starting with a letter or digit, at most 63 characters.      |
| `title`    | text          | none     | The name people read on EDGAR's pages, 1 to 60 characters. Unset, the `name` stands in.                                |
| `projects` | list of names | `[]`     | The projects. Each name is also a folder: `projects/<name>/edgar.toml` must exist and its `[project] name` must match. |

### [database]

| Key                        | Type          | Default                          | Meaning                                                                                                                                                     |
| -------------------------- | ------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url_variable`             | variable name | `EDGAR_DATABASE_URL`             | The variable that holds the owner's database URL. EDGAR uses it only to run migrations, and `edgar run demo` and `edgar events` use it to read.             |
| `application_url_variable` | variable name | `EDGAR_APPLICATION_DATABASE_URL` | The variable that holds the application role's URL. `edgard` uses it for everything but migrations. It must sign in as a different role than the owner URL. |

A variable name is upper case letters, digits and underscores, starting with a letter.

### [server]

| Key    | Type                     | Default | Meaning                                                               |
| ------ | ------------------------ | ------- | --------------------------------------------------------------------- |
| `port` | whole number, 1 to 65535 | `4100`  | The port `edgard serve` listens on. `EDGAR_PORT` wins when it is set. |

### [access]

`[access]` gives each person their first roles. When someone signs in for the first time, or the first time after an upgrade, EDGAR stores the roles `[access]` gives them, and from then on the database holds that person's roles: an Admin changes them in Settings › Members or with `edgar members role` and `edgar members remove`, and the change applies at that person's next request, with no restart. Editing `[access]` later changes nothing for someone whose roles are stored; it still decides for people who have not signed in yet, once edgard restarts. A role is `viewer` (reads), `operator` (also acts on runs) or `admin` (also edits settings, sees the agents, the integrations and the errors log feeders bring in, and sees what runs cost). `none` means no access. Only a workspace `admin` sees costs: on the Usage page, in `edgar usage`, and beside runs, steps, agents and Chat messages. Every cost is an estimate at API list prices, even for a request a subscription served.

| Key               | Type                                    | Default | Meaning                                                          |
| ----------------- | --------------------------------------- | ------- | ---------------------------------------------------------------- |
| `default_role`    | `none`, `viewer`, `operator` or `admin` | `none`  | The role of a signed-in email that has no grant at all.          |
| `grants`          | list, at most 500                       | `[]`    | One role for one email, for the workspace or for one project.    |
| `invitation_days` | whole number from 1 to 7                | `7`     | How many days an invitation an Admin sends waits to be accepted. |

Each grant:

| Key         | Type                                    | Default  | Meaning                                                                                      |
| ----------- | --------------------------------------- | -------- | -------------------------------------------------------------------------------------------- |
| `email`     | email                                   | required | The person's email, compared in lower case.                                                  |
| `role`      | `none`, `viewer`, `operator` or `admin` | required | The role.                                                                                    |
| `project`   | project name                            | none     | Limits the grant to one project. Without it, the grant is for the workspace.                 |
| `github_id` | whole number above 0                    | none     | The person's numeric GitHub user id. A GitHub feeder uses it to know the author of an issue. |

Rules:

- Give each email at most one workspace grant and one grant per project.
- Give each `github_id` to one email only.
- An email with any grant holds its workspace grant, or none. `default_role` applies only to an email with no grant at all.
- Someone with no role anywhere is refused at sign-in, and nothing is stored about them.
- An Admin can also invite an email in Settings › Members or with `edgar invitations send`. The person accepts it by signing in with that verified email before it expires, and gets the invitation's role; the workspace's `membership` checks are asked first. Sending again replaces the invitation with a fresh expiry. Nothing in the invitation is a secret: the sign-in proves the email.
- `github_id` stays in `[access]`: it links a GitHub author to an email, whatever role the database holds for that email.
- To remove someone, give them a grant with `role = "none"`. A member can do this to themselves with `edgar account leave`, unless they are the last admin.

Roles also decide trust. A work item whose author has an `operator` or `admin` role in the project starts a team run. Any other author starts a read-only run. See [Work items and runs](../concepts/work-items-and-runs.md#trust).

### [workers]

| Key         | Type                | Default  | Meaning                                                                                               |
| ----------- | ------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `processes` | `"auto"` or 1 to 64 | `"auto"` | How many worker processes a deployment runs. `edgard workers` prints the number, for a deploy script. |
| `slots`     | 1 to 16             | `1`      | How many steps one worker process runs at once.                                                       |

Each worker process opens up to `slots` + 7 database connections: one per slot, six for its background loops and one that hears wake-ups. The API opens a pool of 10. `edgard`'s health checks add these up, and fail with `error_connection_budget_exceeded`, so `/health` answers 503, when the total is more than the database's `max_connections` less the connections it keeps for superusers. Lower `processes` or `slots`, or raise `max_connections`.

### [retention]

| Key         | Type                      | Default | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `days`      | 1 to 3650, or `"forever"` | `90`    | How long finished runs, and everything they recorded, are kept. The engine reads it again on each retention pass, so a change applies without a restart. A retry that outlives the run it retried still counts for its card: what it decided, such as a decline, holds for the card's next version or sighting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `slot_days` | 1 to 3650                 | `2`     | How many whole days a failed run keeps its slot, the checkout it worked in, so a person can retry it with its work in place. A worker with agent sessions sweeps slots a minute after it starts and then every hour: it removes the slot of a succeeded or cancelled run at once, of a run whose pull request merged and that only waits for the fix to deploy (see [`[releases]`](#releases)) at once, of a failed run once it finished more than `slot_days` ago, and of a run retention deleted once the slot is a day old. It never removes the slot of a run still going or waiting on anything else. A retry works in the slot of the run it retries, so a slot is judged by its newest retry: a failed run that was retried keeps no hold on it, and a retry still going keeps it however long ago the first run failed. The sweep reads the key again on each pass. |

### [limits]

Limits on what a card run and a Chat answer do. Every key is optional, and an unknown key is refused. Edgar reads them when it starts, so a change applies after a restart.

| Key                  | Type                | Default | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------- | ------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `max_attempts`       | 1 to 20             | `3`     | How many times a change may be refused by the checks or the policy before the plan goes back to the planner; once the run has planned again twice, it ends declined, with the refusal on the card.                                                                                                                                                                                                                                                                                                                                                                                  |
| `max_repairs`        | 1 to 10             | `3`     | How many times one failing CI check is run again before its failure counts as real, and how many fixes EDGAR pushes for real CI failures before it stops repairing, says why on the card, and leaves the pull request ready for review with the failing checks under Open before merge.                                                                                                                                                                                                                                                                                             |
| `ci_wait_minutes`    | 1 to 1440           | `30`    | How long the run waits for CI on its pull request. Past it, the pull request stays ready for review, names the unfinished checks under Open before merge, and the run fails with `error_ci_stopped`. A repository that reports no check within 3 minutes of a push is treated as having no CI, and so is a head whose every check skipped until this wait ran out: then no tests ran in CI and readiness rests on EDGAR's own checks.                                                                                                                                               |
| `prs_per_hour`       | 1 to 1000           | `10`    | How many pull requests card runs open across the workspace in an hour. A run over it waits five minutes and counts again.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `prs_per_day`        | 1 to 10000          | `40`    | The same, over a day. A run still over a limit when its deadline comes fails with `error_pulls_limited`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `triage_concurrency` | 1 to 64             | `3`     | How many card runs are in triage, stage 0, at once. Others wait in the queue.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `review_passes`      | 1 to 20             | `3`     | How many review rounds a run does while the upheld findings do not shrink, counting the rounds of the plans before a replan, though each new plan still gets one fix round. Rounds whose findings shrink every round go on past it. Only blockers and majors count as findings here. When the last round still upholds findings that did not shrink, the plan goes back to the planner; once the run has planned again twice, it ends declined with the reason on the card.                                                                                                         |
| `large_diff_lines`   | 0 to 100000         | `200`   | When the last diff of a run is longer than this many lines, its pull request body puts a "Large change" note before what changed, in the "More details" fold, that gives the lines and files and asks the reviewer to read it in parts. It never blocks the pull request. `0` turns the notice off.                                                                                                                                                                                                                                                                                 |
| `chat_answer_usd`    | above 0, to 1000    | none    | The most one Chat answer may spend, in dollars. Absent, a Chat answer has no money cap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `write_usd`          | above 0, to 1000    | none    | The most one writing run, such as an extension's release notes, may spend, in dollars. Absent, a writing run keeps `chat_answer_usd`'s cap.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `min_free_disk_gb`   | 0 to 10000          | `2`     | The free disk, in gigabytes, below which a worker starts no new run. EDGAR looks at most once a minute at the workspace folder and, on a worker with sessions, `EDGAR_SLOTS_ROOT`, `EDGAR_RUNS_ROOT` and `EDGAR_CACHE_ROOT`. Runs already going finish. While it is low, the worker's health check warns and logs `disk low`, and logs it each time it goes low; the admins on the list of an `email` mount get one mail a day for each folder that is low. 0 turns the floor off.                                                                                                  |
| `daily_usd`          | above 0, to 1000000 | none    | The most the workspace may spend on models in a UTC day, in dollars, over every project, Chat answers included. Once the day's spend reaches it, no new run starts, a Chat answer's included: it waits, and starts on its own the next UTC day, or after a restart with the cap raised. Runs already going carry on, so the day can end a little over the cap. A worker looks once a minute; the Usage page shows what was spent and until when new runs wait, and the admins on the list of an `email` mount get one mail for that day or month. Absent, the day has no money cap. |
| `monthly_usd`        | above 0, to 1000000 | none    | The same over a UTC calendar month. The Usage route reads both caps, what each window spent and whether new runs wait, as `limits`, for a reader who sees every project. The Usage page shows them beside the day and the month, draws the daily cap on its chart, and says when new runs wait.                                                                                                                                                                                                                                                                                     |
| `run_usd`            | above 0, to 1000000 | none    | The money cap each new run gets, in dollars: what one run may spend on models before it stops and asks a person to raise its budget or stop. The question shows on the run's Answer page like any other: "Continue" adds the run's first cap again, "Stop" ends it. It is no more than `daily_usd` when both are set. A run keeps the cap it started with, and a retry keeps it too. Chat answers keep `chat_answer_usd`. Absent, a run has no money cap. Settings › Budgets shows and changes it with `daily_usd` and `monthly_usd`.                                               |

### [reminders]

Optional. Reminders for a run that waits on a person, such as a question or an approval. The first notice goes out when the run starts waiting; reminders are the ones after it. Without this table, or with `enabled = false`, nothing is reminded. Every key is optional, and an unknown key is refused. Edgar reads them when it starts, so a change applies after a restart. Settings › Reminders shows and changes them.

| Key           | Type                                   | Default | Meaning                                                                                                                                                                                                                                                                               |
| ------------- | -------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`     | `true` or `false`                      | `false` | Whether EDGAR reminds people at all.                                                                                                                                                                                                                                                  |
| `first_after` | minutes or hours, from `5m` to `24h`   | `"1h"`  | How long a run waits on a person before the first reminder, written as `30m` or `2h`. A held draft's question, which only a run from an earlier release can still wait on, is left out: after 3 days, EDGAR marks its pull request ready instead of reminding.                        |
| `every`       | minutes or hours, from `15m` to `168h` | `"4h"`  | How long between the reminders after the first, until someone answers or the run stops waiting.                                                                                                                                                                                       |
| `quiet`       | `"off"`, or `"HH:MM-HH:MM"`            | `"off"` | The hours with no reminders, such as `"20:00-08:00"`, which runs past midnight. A reminder due in them waits for the end of the window, and only the latest one due is sent, not each one missed. The times are in the zone `EDGAR_TIME_ZONE` names for edgard, UTC when it is unset. |

A worker looks once a minute. Each reminder is queued once, however many workers look, on the channels the person chose for a run that waits on them in Settings › Notifications. Only the person who started the run is reminded, since a run does not record who else may answer. A reminder reaches them as a Slack direct message or an email, the way every notice for one person does, and repeats the question the run waits on.

### [agents]

| Key                | Type                            | Default | Meaning                                                                                                                                                                                                                                                                                                                      |
| ------------------ | ------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills`           | list of skill names, at most 32 | `[]`    | Skills every agent loads, first in its list and once each.                                                                                                                                                                                                                                                                   |
| `skills_on_demand` | true or false                   | `false` | With `true`, a session's prompt lists each skill with its purpose and its section headings and tells the agent to read a skill, or only the sections it needs, when its instructions name it or the task needs it. With `false`, the prompt tells it to read every listed skill before it starts.                            |
| `tool_output_cap`  | whole number, 1000 to 150000    | unset   | The most characters of a shell command's output a Claude Code session keeps in its context, set as `BASH_MAX_OUTPUT_LENGTH` in the session's settings of every agent, read-only ones included. It does not cap what the session's file-reading tool returns. Unset leaves Claude Code's own limit. Other runtimes ignore it. |

- A listed skill that does not exist fails with `error_skill_unknown`, naming `edgar.toml` and the closest skill name.
- An agent that these push past 32 skills fails with `error_agent_skills_exceeded`.
- The list applies when a worker syncs its agents and when a session starts.
- `skills_on_demand` and `tool_output_cap` apply to sessions that start after a worker restarts. With no skill copied into the session's slot, `skills_on_demand` changes nothing.
- Limit: a change to `[agents] skills` shows in new sessions at once, but the agent rows a worker already synced are not marked as changed.

### [routing]

Optional. It lets several projects read one feeder mount, the way a single queue feeds many services. Without it, each project that names a mount in `[[feeders]]` starts its own run for every item, so EDGAR refuses to load a workspace where two projects read the same mount and `edgar.toml` has no `[routing]` (`error_routing_missing`).

| Key               | Type         | Default | Meaning                                                                                                                              |
| ----------------- | ------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `default_project` | project name | none    | The project that takes an item no label or text routes. It must be listed in `workspace.projects` (`error_routing_project_unknown`). |

Each item of a shared mount starts one run, in one project, by these rules in order:

1. A label equal to a project's name or alias, case aside, with or without a `svc:` prefix. When labels name two projects, EDGAR does not guess: the item falls to rule 2, then to rule 4, and the poll logs `items not routed by name`.
2. The one project whose repositories hold the commit the item names, such as the build commit a log line carries. A forge's answer is proof, so it comes before the text. EDGAR asks the forge of every repository of each project that reads the mount, at most 10 repositories a project, once per repository and commit while the worker runs. When several projects hold it, as a fork or a shared history does, the one whose branch reaches it wins. When no project or several still hold it, this rule passes. A project with no repository a forge can be asked about, a repository the forge cannot see, and a branch the forge cannot compare count as not holding the commit. When a forge mount fails, such as on a rate limit, it is not asked again until the time it names, or for a minute, and the mount's page waits for the next poll, logged as `feed held for commit lookup`; a mount waits at most an hour from its first held poll until a page goes on, and then this rule passes. A no from the forge, and a repository it cannot see, are asked again after 15 minutes, since the commit may be pushed later. Each time this rule passes for an item that names a commit, the poll logs it under `items not routed by name` with `commit` set to `none`, `several`, `unknown` or `unasked`. At start, `edgard` logs `commit routing off` once for each shared mount where a project's commits cannot be asked about, naming the project and why; it is a warning when another project of the mount could be asked. Feeders set the commit from what they read, such as the `commitPattern` of `google-cloud-logging`.
3. Exactly one project name or alias standing alone in the item's title and body.
4. A `default:<name>` label that names a project or alias that reads the mount. Feeders set it from their own options, such as the `defaultProject` of `aikido` and `vanta`.
5. The default project, when it reads the mount.
6. Otherwise no run starts, and the poll logs `items not routed by name` once for that version of the item.

The `github` Dependabot feeder labels each alert `svc:<repository name>`, and `aikido` and `vanta` label each finding with the project of each place it names, so give a project the names its repositories, images or resources go by as aliases. An image tag or digest and a pull request number are dropped first, so `registry.example.com/acme/api:1.2` and `acme/api#12` both label `svc:api`.

A card stays with the project that first ran it, even when a later edit names another. Triage or the planner can move a team card to any project of the workspace whose repository holds its code, whether or not that project reads the mount, as [A card can move to another project](../concepts/work-items-and-runs.md#a-card-can-move-to-another-project) says; the card's later versions follow it there. Comments act in one project too: a mention or a request to take the card counts in the project that ran the card, or else in the default project, or else the first project that reads the mount. Routing reads only what the item carries, and what a forge says about the item's commit, so it works for any feeder whose items have labels and text. A shared mount is polled once per interval, by the feed of its lead project (the default project when it reads the mount, else the first), and each item is stored once. The run an item starts still takes the trust, `workflow`, `tracker` and `mentions` of the `[[feeders]]` entry of the project it routes to, so `poll_seconds` is the lead project's.

### [checks]

Optional. It names scripts kept in the workspace folder that every project's checks and setup steps can call by name, such as a `qa-tests` script shared by several projects.

| Key       | Type                                  | Default | Meaning                                                                                                         |
| --------- | ------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `scripts` | folder relative to the workspace root | none    | The folder whose scripts come first on the `PATH` of every `[[checks]]` and `[[setup]]` command, such as `bin`. |

The folder must be inside the workspace: an absolute path and a `.` or `..` segment are refused. A check never sees the workspace folder itself, which holds `.env`. Before each check and setup step, EDGAR copies the folder's top-level regular files into the checkout's `.git/edgar-scripts`, read-only, and puts that folder first on the command's `PATH`, before the tools EDGAR installed. Links, subfolders and files whose names start with a dot, such as `.env`, are not copied. The files may hold 16 MiB together; past that, the check fails with `error_check_scripts_too_large`. A folder that is missing or is a link fails the check with `error_check_scripts_unreadable`, and `edgar doctor` reports it with `error_check_scripts_missing`. A check cannot change the copies: the checkout's `.git` is read-only in its unit, and the copy is made afresh for the next one.

### [sandbox]

Optional. The package registries that agent sessions, checks and setup steps reach through the registry tunnel, on port 443 only.

| Key              | Type                           | Default                                                                                                                                                         | Meaning                                                                                                                                      |
| ---------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `registry_hosts` | list of host names, at most 50 | `proxy.golang.org`, `sum.golang.org`, `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org`, `files.pythonhosted.org`, `index.crates.io`, `static.crates.io` | The hosts the tunnel lets through. A list replaces the defaults, so name every registry the projects need, such as a private package mirror. |

Each host is a lowercase name with at least one dot, such as `registry.npmjs.org`, with no scheme, path, port or wildcard, named once. An empty list lets no session reach any registry. EDGAR reads the list when it starts, so a change applies after a restart.

### [workflows."card.to-pr"]

Optional. Knobs of the `card.to-pr` workflow for every project. A project file can set the same table, and each knob it sets wins over this one. Values that already have a home stay there: review rounds and CI reruns are in [`[limits]`](#limits), and the labels that mark a card a bug are `bug_labels` under [`[project]`](#project).

| Key                       | Type                  | Default | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | --------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review_growth_ratio`     | number, 1 to 10       | `1.5`   | How many times its first round's changed lines a review round's change may grow to. Past it, the plan goes back to the planner with what the review loop learned.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `review_extra_files`      | whole number, 0 to 50 | `2`     | How many new files outside the plan one review round's change may touch, tests not counted. Fewer are added to the plan; past it, the plan goes back to the planner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `bounce_without_findings` | true or false         | `true`  | Whether the bouncer runs on a review round that raised no findings. With `false`, such a round goes straight on, as when the bouncer is turned off in [`[stages]`](#stages); a round with findings is always bounced.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `bounce_reads_first`      | true or false         | `false` | Whether the bouncer decides each finding by reading the code and the diff first, and reproduces it in a throwaway copy only when reading cannot decide it. Its prompt then gives the base commit to read the change against and the size of the diff the reviewer read. Each finding it upholds must carry its evidence, which the fixer reads as such; a verdict that upholds one without it goes back to the bouncer once, and a finding the second verdict still upholds without evidence is dropped, with that as its reason. With `false`, it reproduces every finding before it upholds it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `full_first_review`       | true or false         | `false` | Whether round 1's reviewer is asked for every finding it can see, not only the first few, and each round after a fix reviews only what the fixer changed since the round before, which its prompt gives in place of the whole diff. A round like that which finds nothing is followed by one full review of the whole change before the verifier. Every round counts toward `review_passes` in [`[limits]`](#limits), and the last round it allows, like every round after it, reviews the whole change, so the full review never adds a round past it. When the full review is that last round, the fixer runs only when it upholds fewer findings than the last round that upheld any; otherwise the plan goes back to the planner. At the default 3 rounds: round 1 upholds a finding, the fixer runs, round 2 reviews the fix and finds nothing, and round 3 reviews the whole change and upholds one, so the plan goes back. With this knob on, a project may set `review_passes` one higher to keep the same number of fixes. It needs a sandbox that protects the checkout's history, since the changes are read against the commit the round before saved; under any other, or when that commit cannot be read, the round reviews the whole change. |

A worker with agent sessions checks every `[workflows]` table of `edgar.toml` and of the project files when it starts, and does not start when a knob is unknown, belongs to a workflow that takes none, or is out of range: it gives `error_workflow_knob_invalid`, naming the file and the key. `edgar init` writes these knobs at their defaults, commented out.

A run reads its knobs once, at its first step, with its [stage settings](#stages), and keeps them. A change to a file never moves a run that has started.

### [modes]

Optional. The tools each run mode allows, by mode. A run's mode is picked by EDGAR, never by the text it works on: a card or chat from someone on the team runs in `feeder_team`, a card from anyone else in `feeder_outside`, and a scheduled log check in `investigate`. Every session gets only the tools its agent names that its run's mode allows. Without this table, the six built-in modes keep these tools:

| Mode             | Tools                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| `interactive`    | `fs.edit`, `fs.read`, `fs.search`, `memory.capture`, `memory.recall`, `shell`                               |
| `feeder_team`    | `fs.edit`, `fs.read`, `fs.search`, `logs.read`, `memory.recall`, `shell`, `shell.readonly`, `shell.scratch` |
| `feeder_outside` | `fs.read`, `fs.search`, `memory.recall`                                                                     |
| `reviewer`       | `fs.read`, `fs.search`, `shell.readonly`                                                                    |
| `bouncer`        | `fs.read`, `fs.search`, `shell.scratch`                                                                     |
| `investigate`    | `logs.read`, `memory.recall`                                                                                |

`feeder_team` holds the read-only and scratch shells because a team run's reviewer, verifier, analyst and bouncer use them.

A mode this table names takes the tools listed for it instead. Only these six names are accepted, since EDGAR starts runs in no other mode. A mode lists at most 64 tools, by the names an `AGENT.md` uses. `feeder_outside` may only read: it may list `fs.read`, `fs.search` and `memory.recall`, and nothing else, so an outside author's text never drives an edit, a shell or the project's logs. Narrowing a mode narrows every agent in its runs: a team run's reviewer loses `shell.readonly` when `feeder_team` no longer lists it.

A worker with agent sessions checks this table when it starts, and does not start when it names another mode (`error_mode_unknown`), lists a tool that does not exist (`error_mode_tool_unknown`) or gives `feeder_outside` more than reading (`error_mode_outside_write`). A mode may also list a tool a mounted extension offers, by its mount id, two underscores and its own name, such as `status-page__open_incidents`; `feeder_outside` may not, and the worker does not start when a mode or an agent names one that no mount offers (`error_session_tool_unmounted`).

## projects/<name>/edgar.toml

```toml
[project]
name = "api"
description = "The public API."
protected = ["include/generated.h", ".github/**"]
never_edit = ["certs/**"]

[[repositories]]
url = "https://github.com/acme/api"
branch = "main"

[[feeders]]
mount = "linear"
workflow = "card.to-pr"
poll_seconds = 60

[routing]
aliases = ["public-api"]

[[setup]]
name = "native-libraries"
run = "make -C native build"

[[checks]]
name = "unit-tests"
run = "bun test"

[stages.implement]
timeout_minutes = 120
```

### [project]

| Key              | Type                                       | Default   | Meaning                                                                                                                                                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | text                                       | required  | Must equal the folder name. Same rules as the workspace name.                                                                                                                                                                                                                                                                                                 |
| `description`    | text, at most 500 characters               | none      | A short description.                                                                                                                                                                                                                                                                                                                                          |
| `protected`      | list of path globs, at most 50             | `[]`      | Paths agents may edit, but the person who merges approves, such as `include/generated.h` or `.github/**`. See the note below.                                                                                                                                                                                                                                 |
| `never_edit`     | list of path globs, at most 50             | `[]`      | Paths agents never read or edit, such as `certs/**`. See the note below.                                                                                                                                                                                                                                                                                      |
| `bug_labels`     | 1 to 10 labels, each at most 50 characters | `["bug"]` | A card with one of these labels, in any case, is a bug: its fix must name a test that fails on the base commit. A plan of type bug-fix, security-fix or performance-fix that names a test is proven the same way.                                                                                                                                             |
| `analyze`        | boolean                                    | `false`   | `true` runs the analyst after triage decides to work: it finds the root cause, read-only, and the plan, the implementer and the reviewer see what it found. The pull request gives that cause under "Cause", in place of triage's reason.                                                                                                                     |
| `allow_installs` | boolean                                    | `false`   | `true` lets the project's agent sessions run package installs, such as `yarn add` or `pip install`, which the guard refuses otherwise, and their prompts no longer say installs are refused. Every other deny rule stays. Use it for a project whose changes often add or bump dependencies; the registries a session reaches are still only the workspace's. |

Each `protected` and `never_edit` glob is a path relative to the repository root, 1 to 200 characters, matched as `Bun.Glob` reads it: `certs/**` covers the folder, `*.pem` covers only files at the root. An absolute path or a `..` segment is refused.

An agent edits a `protected` path like any other when the card needs it. Triage, the planner and the implementer are told the path is protected and that the person who merges approves it. A protected path never blocks a push and never asks anyone: when a `card.to-pr` or `card.revise` change touches one, EDGAR pushes it and its pull request names each such path under "Open before merge", so the person who merges approves it. A `pr.review` fix never changes a protected or forge configuration file of the pull request it reviews: a push that would is refused with `error_protected_path`.

A `never_edit` path holds material agents never read or edit, such as keys and certificates. An agent session refuses a read, a search or an edit of one, a shell redirect from or into one, and any shell command whose words name one; the agent is told the path is never_edit. Those refusals read the call's words, so they do not see a search over a folder that holds one, a program that opens one by a name it builds, a path written as `$PWD/...` or `$(pwd)/...`, a glob, or a relative path after a `cd`. So the session's sandbox also makes each never_edit path that exists in the checkout read-only, and it refuses a write to it from any program. The sandbox does not make a never_edit path unreadable: that is not yet built. A new file a glob matches does not exist yet, so the sandbox cannot make it read-only; a symbolic link and a name with a space or a quote are not caught either. Triage, the planner and the implementer are told the never_edit paths: a card that asks only for a change to one goes to a person, a plan never lists one, and the implementer asks for a new plan rather than edit one. When a change still touches one at push time, EDGAR pushes nothing and the run ends with `error_never_edit_path`, which names each such file; nobody is asked. A project without `protected` or `never_edit` works as before.

### [[repositories]]

At least one.

| Key        | Type         | Default                | Meaning                                                                                                                                                                                                                                                                                                                                |
| ---------- | ------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`      | https URL    | required               | The repository.                                                                                                                                                                                                                                                                                                                        |
| `branch`   | text         | the default branch     | The branch runs start from.                                                                                                                                                                                                                                                                                                            |
| `ci`       | boolean      | `true`                 | `false` says the repository has no CI: a card run does not wait for CI checks, is marked ready on EDGAR's own checks alone, and the pull request says so. `edgar doctor` names such projects, and warns when one also has no `[[checks]]`, because then nothing proves a change, and its pull requests say so under Open before merge. |
| `forge`    | mount id     | the only forge mounted | The forge mount the repository is pushed through, such as `github-public`. Needed when the workspace mounts two forges, for example the github extension twice with two installations. `edgard` and `edgar doctor` refuse a name that is no mounted forge, and a repository with none named while two forges are mounted.              |
| `sign_off` | boolean      | `false`                | `true` ends every commit EDGAR makes in the repository with a `Signed-off-by:` line for the account it commits as, for a repository that requires a sign-off. On github that is the token's user or the App's bot, with its no-reply email.                                                                                            |
| `labels`   | list of text | `[]`                   | Up to 10 labels, each at most 50 characters, that EDGAR adds to every pull request it opens in the repository, such as `["agent-authored", "needs-review"]`. The forge creates a label the repository does not have yet. A forge that cannot label pull requests skips them. On github the token or the App needs to write issues.     |
| `private`  | boolean      | `false`                | `true` says the repository is private, so the pull requests EDGAR opens there link the card they answer, when the forge also says the repository is private. The link is added when the body is updated after CI. A public repository's pull requests never link the card.                                                             |

Agent sessions work on the first repository of the project.

### [[feeders]]

At most 50. A feeder connects a mounted extension's feeder to a workflow.

| Key                   | Type                                                              | Default              | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mount`               | mount id                                                          | required             | The mount whose feeder reads the work, such as `linear` or `github`. It cannot be `none`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `name`                | mount id                                                          | the value of `mount` | The feeder's name. Give each feeder of a project its own name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `workflow`            | workflow name                                                     | required             | The workflow each work item starts, such as `card.to-pr`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tracker`             | mount id                                                          | `none`               | The mount that writes comments, status and labels back. `none` writes nothing back. See the note below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `poll_seconds`        | 10 to 86400                                                       | `60`                 | How often the feeder reads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `mentions`            | 1 to 10 words or handles, each up to 100 characters               | `@edgar`             | The words or handles a comment on one of this feeder's cards must name for EDGAR to act on it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `silent_after_days`   | 1 to 365                                                          | none                 | How many days the feeder may find no new item before EDGAR sends one `unhealthy` [health notice](../guides/email.md#health-notices) that names the project, the feeder's mount and the days, and asks to check its credentials and the source it reads. A silent feed usually means its credentials or its source broke. The days count from its newest stored item, version or comment, or from when the feed was made if it stored none. It is told once per silence; a new item ends it. A paused feeder is not told. Without it, EDGAR never checks.                                                                                                                                                        |
| `pause_after_nothing` | 1 to 50                                                           | none                 | How many of the feeder's cards in a row may end without a change before EDGAR pauses the feeder and sends one `unhealthy` [health notice](../guides/email.md#health-notices) that names the project, the feeder's mount and the count, and says how to resume it. A card changed something when its newest run, retries counted, succeeded; one that failed or was cancelled, declined included, changed nothing, and a card whose run is still going is not counted. Many such cards in a row usually mean the feeder reads something EDGAR cannot act on. The check runs once a day. After [`edgar feeds resume`](cli.md), only cards that end later count. Without it, EDGAR never pauses a feeder for this. |
| `trust`               | `authors` or `team`                                               | `authors`            | `authors` decides trust from each item's author, as in [Trust](../concepts/work-items-and-runs.md#trust). `team` is for a machine-written feeder: the incidents of a log feeder or of `edgar-self`, the alerts of a github mount with `feed = "dependabot"`, and the findings of `aikido` and `vanta` start team runs that may open a pull request.                                                                                                                                                                                                                                                                                                                                                             |
| `team_authors`        | 1 to 5 starts of author ids, each a lowercase word with its colon | none                 | Items whose author id starts with one of them start team runs, as `["user:"]` does for `user:17`. See below what that opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `statuses`            | table of state names                                              | none                 | The tracker states a team run moves its card to on the feeder's own mount, by stage: `working`, `review`, `waiting`, `testing` and `done`. Every stage is optional, and a stage you leave out moves nothing. Leave out `done` and EDGAR never moves a card to done. The table also holds the states of a card EDGAR filed for the feeder's items on another mount. Without it, EDGAR only comments there, and a filed card follows the `statuses` of the project's feeder of the tracker's mount. See the note below.                                                                                                                                                                                           |
| `batch`               | table                                                             | none                 | How many findings of one kind one run may fix together, and how long the first waits for the rest of its sweep: `max` 2 to 20 cards (default 8), `wait_minutes` 1 to 60 (default 15). Only team runs batch. See the note below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `label`               | a short slug, such as `prod-error`, at most 40 characters         | the mount id         | What people see as the source of the feeder's machine-written findings, such as log incidents or scanner findings, in brackets after the card's title in Slack. Cards a person wrote show no source. A card EDGAR files for the feeder's items wears it as a label.                                                                                                                                                                                                                                                                                                                                                                                                                                             |

With `batch`, a feeder's findings that one change can fix together share one run. The github extension's Dependabot alerts and Aikido's `open_source` and `docker_container` findings are of the kind `dependencies`. Other findings, and every item a person wrote, run alone. The first finding of a kind starts a run that waits `wait_minutes` before a worker takes it. Each later finding of the same kind for the same project joins that run while it waits and no worker has taken it yet, up to `max` cards; once a worker took it, even if the run went back to the queue, a later finding starts a new batch. The planner and every agent after it read all the cards, as data. The run moves, comments on and reacts to every card it carries, and its pull request lists the others under "Also fixes", each by its title, linked to it only when a person wrote it. A later change to a carried finding goes to the same run. A question the run asks goes to its first card only. Not yet built: a batch whose run fails is not split into runs of one card; retry the run, or close the finding that breaks it.

A scanner finding can also name what one change fixes: its fix targets. The github extension's Dependabot alerts and Aikido's `open_source` findings name each package they are about as `api|npm|tar`: the last part of the repository name, the package's ecosystem as Dependabot names it, and the package name, all in lower case. Aikido takes the ecosystem from the manifest or lock file the finding names, such as `package-lock.json` for `npm`. A finding names all of its targets or none: an Aikido group that holds a container finding, an issue without a package or a file of no known ecosystem names none, and so does a finding with more than 100 targets. With `batch`, a finding rides the feeder's waiting run that already fixes every one of its targets, whatever its kind, before the oldest waiting run of its kind; the same rules as above apply: no worker took it, nobody asked it to stop, and it has room. Any other finding starts its own run, even when another run of the project fixes the same package. Triage and the planner then see every other run's targets and the paths its plan changes, and end the card as a duplicate only when another run fixes every one of its targets, each to a version that also ends the card's findings. A finding without targets runs as before. Not yet built: Vanta tests name no fix targets, since the vanta feeder does not read which ecosystem a vulnerable package is from.

```toml
[[feeders]]
mount = "github-alerts"
workflow = "card.to-pr"
trust = "team"
batch = { max = 8, wait_minutes = 15 }
```

On a mount a feeder reads, EDGAR writes only comments and its "seen" reaction, on the item a run came from: a run's question goes there whatever `tracker` says, with its answers in words, and a team member's reply answers it: its first line names an answer and the lines after it are an instruction. It never writes the team's labels to a mount it feeds from, and writes status there only when the feeder sets `statuses`. When `tracker` names the same mount as a feeder that sets no `statuses`, `edgard` logs `team trackers take comments only`, posts the run's comments there and refuses its status and label writes, except the status of a card EDGAR filed there for a feeder that sets `statuses`. To write labels back, name a different mount id.

An item from another mount is not a card on your tracker: a finding a scanner or a log source wrote, such as an Aikido issue, a Dependabot alert or a log incident, and equally a report a person sent through an application. When a feeder's `tracker` names a mount of another kind, such as a `linear` tracker for a GitHub or application feeder, EDGAR files a card there for each run one of its items starts, once, as earlier versions did for findings, and the run's comments and labels go to that card. An item that answers requests, such as a pull request handed over for review, keeps one card across all its runs: a later request on it writes to the card its first run filed. When such an item's title, branch or text names a card of the tracker by a key whose prefix the tracker declares, such as `ENG-412` for a Linear team `ENG`, its runs use that card by the id the tracker gives it and nothing is filed; a key the tracker has no card of files a card as usual, and while the tracker cannot be read the run waits with no card for the next poll rather than file one, writing nothing to the tracker meanwhile. A card an item names stays the person's: its runs never change its assignee, move it only forward to working and review, and leave its status alone while a run started from that card is live, and a comment on it never answers or starts the item's runs. The rest of this paragraph is about filed cards. The team talks to EDGAR on that card: a team member's comment there counts as a comment on the run's own item. It answers the run's open question, and it starts `card.revise` while the run waits for its merge or is parked after it opened its pull request. When the run ended without a merged change (failed, cancelled or declined), any team reply on the card starts the card again, including one that says the card is a duplicate or only asks EDGAR a question: that costs a run, whose triage may decline the card. Talk between people is the exception, as below. The new run is a retry from the start of the card's newest run that started from its beginning, with the same settings and filed card; its trust is decided again from its item with the grants as they stand now, as a retry from the web app is. It carries the reply as the team's instruction, which triage and the planner read fenced, up to 4,000 characters. The replies one poll reads on the card start one such run, keyed on the newest, and the same reply never starts a second. Nothing starts while any run of the card or of its item still moves, such as a revision, an answer or a later run of the same item, which files its own card, nor once a later run of the same item succeeded. Nothing starts either unless the card is still EDGAR's when the reply is read, as the tracker tells with the reply: assigned to EDGAR, or held by the person, or nobody, that a run of the card handed it to. A reply on a card a person took, or one whose tracker cannot tell who has the card, starts nothing and is not acted on later; assign the card back to EDGAR and reply again. A reply kept while a run of the card was busy counts who had the card when it was read. A reply with no text starts the run without an instruction. A person's edit to the card's title or description starts the card again the same way, without an instruction, keyed on the card and the edited version, only while the card is EDGAR's, as for a reply, and only when the run it would start from did not already carry that text. Every run a reply or an edit starts, and every retry of the card's run, takes the card's title and description in place of the item's once a person edited them; see the tracker's guide. Like any new run, it waits while the workspace is paused or past its spend cap. A run that succeeded is never started again this way, and an outside author's comment, EDGAR's own and one older than the feeder never act. Limit: EDGAR reads replies on a filed card only when the project has a feeder of the tracker's mount and that feeder's poll reads the card. The card is filed in the tracker's first team, assigned to EDGAR, and wears the source feeder's `label`, not the tracker feeder's own filter, so a tracker feeder that selects cards by another label never sees it; see the tracker's guide. A machine's finding is filed on any other mount; a person's card read through one mount and written back through a second mount of the same system is already a card there, so nothing is filed. A run that started before its feeder named such a tracker gets its card on the next poll; an answer replies where its comment is, a revision writes to its parent's filed card, a part of a change keeps the card its parent had when it started, though it posts there only a question for a person, as [One change across repositories](../concepts/workflows.md#one-change-across-repositories) says, and a finished run or a replay gets none. A person's item moves on its own mount by its feeder's `statuses` and its filed card moves by the board's. Limit: two mounts of the same extension count as one system, so a person's report read from one Linear workspace and written back to another is not filed; give such an application its own feeder extension. The card carries the item's title and, as its text, a line naming the feeder's mount and the item's link, then the item's whole text, without the lines that fence outside text for agents. Text past the 60,000 characters a card takes is cut at the last whole line that fits, and a last line says the rest of the item is in EDGAR, with the item's link. A run that gets its card on a later poll files the same text. The card wears the feeder's `label` when it sets one, such as `prod-error`, is assigned to EDGAR (on Linear, in the mount's first team), and is recorded by EDGAR when it files it, so the tracker's own feeder, or a feeder of another mount that reads it, never starts a second run from it. A feeder that reads the card keeps its newest title and description on that record, never as an item of its own. Its text carries no hidden marker; a card filed by an earlier version keeps the one it has, which EDGAR still honours. The tracker must be able to file cards, as the `linear` tracker can. Once the card is filed, the run lists, the run page and Chat name the run by that card's key, such as `ENG-12`, linked to the card, and a search by that key finds the run; its retries take the same name. The filed card moves through the board as the team's own cards do, to the state the project's feeder of the tracker's mount names for each stage; a machine's finding uses its own feeder's `statuses` only when that board names none. Limit: a batch's findings share the one card of the run that leads it.

A team comment that does not name one of the feeder's `mentions` is talk between people, not words for EDGAR, when it is a reply in a thread a person started without asking EDGAR, or when its words open with a mention of a person other than EDGAR's own account and never name EDGAR. A thread whose first comment EDGAR wrote, or that names EDGAR or one of the `mentions`, is EDGAR's, so a follow-up there still acts. Mentions inside code, a code block or a quoted line do not count. Talk never starts `card.revise` and never starts a filed card again, so a question one person asks another, and the answer, cost no run. Everything else acts as before: a reply still answers a run's open question, a comment that names one of the `mentions` still acts in any thread, and a top-level comment that mentions nobody, such as `Use a 5min timeout instead`, still starts one revision. The tracker tells EDGAR who started a thread and who a comment mentions; when it cannot tell, the comment acts as before. See each tracker's guide for what it reads.

With `statuses`, a team run moves its card through the team's columns as it works, the way a person would. Every stage is optional. If you leave out `done`, EDGAR never moves a card to done, and a card ends in `testing` after the merge. A person moves it to Done.

```toml
[[feeders]]
mount = "linear"
workflow = "card.to-pr"
statuses = { working = "In Progress", review = "In Review", waiting = "Waiting", testing = "In Testing", done = "Done" }
```

| Stage     | When the card moves there                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `working` | Triage decides to work on it, and each time the run goes on after a person answered.                                                                           |
| `review`  | The pull request is marked ready for review.                                                                                                                   |
| `waiting` | The run asks a person and waits for the answer.                                                                                                                |
| `testing` | The pull request is merged.                                                                                                                                    |
| `done`    | The merged fix runs where the project deploys, or, with no [`[releases]`](#releases), right after the move to `testing`, since nothing would move the card on. |

A run that ends before its change is merged never leaves its card in `working` or `review`. When EDGAR stops a run, or a person cancels it, the card moves to `waiting`, with the member who asked for the run, or with nobody. A quiet stop moves the card back to `working`, with no comment. A card closed or taken where it came from, or one a step already handed to a person, stays where it is.

While a run works a card, on any tracker, EDGAR keeps two of its own labels on the card, as earlier versions did, and never touches the card's other labels:

- **Who the card waits on:** `edgar:working` while an agent or a long check runs, `edgar:needs-human` while the run waits on a person or after it failed, `edgar:waiting` while it waits on a time limit such as the pull request pace, and none while it waits on the pull request's merge or after it finished.
- **The stage running:** `edgar:stage:<step>`, such as `edgar:stage:implement`, only while that agent or check runs, and none while the run waits or after it ends.

A label the card's team or repository does not have yet is created. A run that answers a question asked on a card sets neither.

A stage left out moves nothing. A move only goes forward: a card a person completed or canceled stays where it is, and so does a card already in the stage's state or in the state of a later stage (`review`, `testing`, `done` after `working`; `testing` and `done` after `review` or `waiting`). A waiting card moves back to `working` when its run goes on. An outside author's card is never moved. The `linear` tracker moves a card to the column with that name. The `github` tracker has no columns, so each name is a label: the issue carries the label of its stage and no other stage's, GitHub creates a label the repository does not have yet, and the move to `done` also closes the issue. An issue a person closed is never moved. Another tracker refuses the move as a value it cannot take.

`trust = "team"` lifts only items a machine writes: log incidents and UptimeRobot downtime (author `logs:<source>`), and scanner findings (author `finding:<scanner>`), Dependabot alerts (author `finding:dependabot:<owner/name>`) among them, never an item a person wrote. `edgard` refuses to start with `error_feeder_trust_needs_logs` when the feeder's mount has no `logs` capability and its feeder is not machine-written.

It is safe for these feeders because the workspace chose the machines that write them: a scanner or monitor it set up, about its own code. The finding text stays fenced as untrusted data inside the prompt, so it never becomes an instruction; `trust` decides only whether the run may push a branch and open a pull request, and a person still merges. The default, `authors`, keeps such items in read-only runs.

`team_authors` is for people who are signed in to your own product, not to EDGAR, such as a developer who reports a problem from inside it. A report of theirs that triage accepts goes on to a pull request, instead of ending read-only after its plan. Know what it opens before you set it:

- Every account whose author id starts that way can start a run. It has the edit and shell tools of a team run, reads the project's code and logs, and gets a [stack](#stack), which runs its code with network access.
- Name a start only when its extension writes it for signed-in people alone. Give visitors and unknown people another start, and leave it out.
- The report stays fenced as untrusted data in every prompt, EDGAR's own items are still dropped, the reporter lends the run no keys, and a comment they write stays outside. A person still merges.
- A start is a word and a colon, so it never matches the author ids of GitHub or Linear, and `logs:` and `finding:` are refused: `trust = "team"` covers what a machine writes.

Two projects may name the same mount when `edgar.toml` has a [`[routing]`](#routing) section; each item then starts one run in one project.

The engine polls only feeders whose workflow the worker loads. Every worker loads `edgar.demo`. A worker with the session variables also loads `card.to-pr`, `card.revise`, `card.answer`, `pr.review`, `document.write` and `window.investigate`. See [Workflows](../concepts/workflows.md#the-workflows-that-exist).

### [routing] of a project

| Key       | Type                                              | Default | Meaning                                                                                                                              |
| --------- | ------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `aliases` | list of text, 1 to 80 characters each, at most 20 | `[]`    | Other names an item of a shared feeder mount may use for this project, in a label or its text. The project's own name always counts. |

A name, alias or project name, belongs to one project only: two projects that answer to the same name, case and a `svc:` prefix aside, fail with `error_routing_alias_duplicate`. See [`[routing]`](#routing).

### [[setup]]

At most 10. Shell commands that build what the checks need and the repository does not hold, such as a native library a Go or Python package links to. Each new checkout runs them once, after EDGAR has installed its tools and fetched its Go modules, before any agent session starts in it. The copy of the base commit the proof on base makes runs them too.

| Key               | Type                    | Default             | Meaning                                                                                                                         |
| ----------------- | ----------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | text                    | required            | A lowercase name with dashes, such as `native-libraries`, at most 40 characters. Give each setup step its own name.             |
| `run`             | text                    | required            | The shell command, 1 to 500 characters. Move a longer one into a script in the repository.                                      |
| `writes`          | `cache` or `checkout`   | `cache`             | What the step may write besides its project's cache: nothing else, or the checkout too, such as `node_modules` from an install. |
| `timeout_seconds` | whole number, 1 to 7200 | `3600`              | How long the step may run.                                                                                                      |
| `cwd`             | text                    | the repository root | The folder inside the repository the step runs in, such as `web`. No `..` and no leading `/`.                                   |

A setup step runs like a check: in its own session unit, as an agent pool user, for at most its `timeout_seconds`, with no model token, and with network only to the package registries [`[sandbox]`](#sandbox) names. It may always write the project's cache, `<EDGAR_CACHE_ROOT>/projects/<name>`, given as `EDGAR_PROJECT_CACHE`. With `writes = "cache"` the checkout is read-only. With `writes = "checkout"` the step may also write the checkout's working tree, never its `.git`, under two rules. It must not change a file the repository tracks: EDGAR compares the tracked files after the step with how they stood before it, so a checkout a merge left changed is fine, and a step that changed one fails with `error_setup_changed_tracked_files`. And what it creates never enters the run's change: EDGAR adds each new path the repository does not ignore, a folder once, to the checkout's git exclude file. The project's checks and agent sessions get the same variable and only read that folder. Setup steps need `EDGAR_CACHE_ROOT`; without it `edgard` logs `project setup skipped` and runs none.

Caching is the command's own job: key what it builds by what it is built from, such as a dependency's commit, and exit at once when that is already there. The first setup step that fails stops the setup, logged as `project setup failed` with the end of its output. The step that made the checkout tries again within its tries, since a registry may blink, and then the run ends with `error_setup_failed`, naming the step and quoting its last 40 lines, before any agent session starts in that checkout. Without `EDGAR_CACHE_ROOT` the run ends with `error_setup_no_cache_folder`. On the copy of the base commit, a setup that did not finish runs no test, so the proof on base says the test could not run rather than proving the fix. See [Self-hosting](../operating/self-hosting.md#tools-go-modules-and-native-libraries) for a worked example.

### [[checks]]

At most 20. The shell commands run in the checkout before a pull request opens. Without any, `edgar doctor` warns that pull requests open with no test run first, and it warns too when every check sets `paths`, since a change outside them runs no check.

| Key               | Type                    | Default             | Meaning                                                                                                                           |
| ----------------- | ----------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | text                    | required            | A lowercase name with dashes, such as `unit-tests`, at most 40 characters. Give each check its own name.                          |
| `run`             | text                    | required            | The shell command, 1 to 500 characters. Move a longer one into a script in the repository.                                        |
| `required`        | true or false           | `true`              | `false` makes the check advisory: a failure is shown on the run and in the pull request, and does not stop the change.            |
| `timeout_seconds` | whole number, 1 to 7200 | `3600`              | How long the check may run. Past it, EDGAR stops the check and counts it as not run.                                              |
| `paths`           | list of globs           | `[]`                | The check runs only when the change touches a path one of these globs matches, such as `"web/**"`. Empty runs it on every change. |
| `cwd`             | text                    | the repository root | The folder inside the repository the check runs in, such as `web`. No `..` and no leading `/`.                                    |

The verify step runs every check that applies to the change. A run goes on when no required check fails for the change's own reason, or when none applies. A check counts as proof only when it ran on the change and passed, is required, and does not fail on the base commit too. When checks ran and none is proof, such as when each one that failed fails the same way on the base commit, the change is unproved: its pull request opens ready for review and says under Open before merge that no check proved it, even when the repository's CI passed. When the repository's CI fails only on checks that fail on the base commit too, the CI proves nothing, and readiness rests on EDGAR's own checks. A check whose `paths` the change does not touch is listed on the run page as not run. A check that fails on the network, such as a name that does not resolve, a dropped connection or a registry answering 502, 503 or 504, or that finds every agent user busy, runs once more two minutes later, and that second result counts.

A check can call the scripts of the workspace folder that [`[checks] scripts`](#checks) names, such as `run = "qa-tests"`.

An agent session may run a check's `run` as it is, or after `cd` into its checkout, without the guard's deny rules or its reviewer. See [The guard](../concepts/sessions-and-sandbox.md#the-guard).

A check needs no tool installed by hand. Each program a check or setup step starts that the session `PATH` does not hold, such as `actionlint`, is installed on the checkout at its latest version, and every tool the repository pins, such as Go from `go.mod` or a tool in `mise.toml`, at its pinned version. See [Self-hosting](../operating/self-hosting.md#tools-go-modules-and-native-libraries).

### [[notices]]

Lines the announcement of a ready pull request carries under its merge risk when the change touches some paths, such as a note that a frontend changed.

```toml
[[notices]]
paths = ["web/**", "apps/frontend/**"]
text = "Frontend affected"
```

| Key     | Type                        | Default  | Meaning                                                                                                                                                   |
| ------- | --------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `paths` | list of path globs, 1 to 20 | required | Paths relative to the repository root, matched as `protected` globs are. The notice shows when a file the change touched in any review round matches one. |
| `text`  | string, 1 to 100 characters | required | The line people see, such as `Frontend affected`.                                                                                                         |

A project has at most 10 notices. A notice shows its line even when the merge risk is low, and the risk's reason stays hidden then, as earlier versions did.

### [stages]

Optional. One table per agent step, such as `[stages.implement]`, named after the step. A table applies to the step of that name in every workflow. The agent steps are `triage`, `analyze`, `plan`, `implement`, `review`, `bounce`, `fix`, `vet`, `ci-fix` and `catch-up` in `card.to-pr`; `discuss` and `fix` in `pr.review`; `revise`, `review`, `bounce`, `fix` and `vet` in `card.revise`, whose gates on a revision are those of `card.to-pr`; `answer` in `card.answer`; `write` in `document.write`; and `investigate` in `window.investigate`. The `revet` step of `card.to-pr`, where the verifier judges a held change again once CI passed, has no table of its own: it runs with the agent and timeout of `[stages.vet]`.

| Key               | Type                   | Default            | Meaning                                                                                                                                               |
| ----------------- | ---------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeout_minutes` | whole number, 1 to 240 | `240`              | How long one turn of the step's agent session may run. Past it, EDGAR stops the session and the step fails with `error_runtime_timed_out`.            |
| `agent`           | agent name             | the workflow's own | The agent that runs the step, such as `careful-reviewer` for `agents/careful-reviewer/AGENT.md`.                                                      |
| `approval`        | `"none"` or `"before"` | `"none"`           | `"before"` makes the run ask a person before the stage starts, once per run. Only `implement`, `review`, `bounce` and `vet` can wait for an approval. |
| `enabled`         | true or false          | `true`             | `false` skips the stage. Only `triage`, `review`, `bounce` and `vet` can be turned off.                                                               |

```toml
[stages.review]
agent = "careful-reviewer"
approval = "before"

[stages.bounce]
enabled = false
```

A worker with agent sessions checks these settings when it starts, and does not start when one is wrong: a stage every run needs that is turned off gives `error_stage_required`, `bounce` without `review` gives `error_stage_needs`, an approval no stage can wait for gives `error_stage_approval_unsupported`, and an agent no `AGENT.md` defines gives `error_stage_agent_unknown`.

A run reads its stage settings once, at its first step, and keeps them, `timeout_minutes` included; a stage with no `[stages.<step>]` table then keeps the default 240 minutes. A change to the project file never moves a run that has started. A run that started before EDGAR kept the timeout reads it from the project file at each turn for a stage its file named then, as before. See [stage settings](../concepts/workflows.md#stage-settings).

Every agent step has this limit, 240 minutes when its stage names none, which is also the most a session unit lives. When a step reaches it, the run ends and its card is told that its stage ran out of time and that a higher `timeout_minutes` under its stage gives it more. A turn also stops at the run's deadline when that comes first; the run then fails with `error_run_deadline_passed`, as if the next step had found the deadline passed. A session that sends no event for 30 minutes, such as one stuck on a tool call that never returns, is stopped too: its turn ends with `error_runtime_silent`, and the step is tried again on its next attempt, resuming the same session.

### [approvals]

Optional. Gates a person must clear before EDGAR acts on this project. They only add to the four gates a person always holds: merging to the default branch, a production deploy, secrets or access, and a destructive operation. No setting removes one of those four.

| Key   | Type                                | Default | What it does                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----- | ----------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `add` | list of `push_branch` and `open_pr` | `[]`    | Once the checks pass and the review is done, the run asks a person before it pushes a branch. An answer of "Open the pull request" goes on to the branch and the pull request, and stop ends the run with nothing pushed. A `card.revise` run asks again before it pushes a revision, with the reviewed diff, since a comment is not this approval; stop pushes nothing and says so in the comment's thread. |

```toml
[approvals]
add = ["open_pr"]
```

### [[investigate]]

Each entry reads the last whole window of a log source and files what the `investigator` agent finds on a tracker. Log text is untrusted.

The same sources also reach the agents of a team run that name `logs.read`, such as the `analyst`, when the project's first repository sets `private = true`. A public repository's agents get no lines, so its public pull requests never show one. When such a session starts, EDGAR reads the last 24 hours of each source, warnings and errors only, within the same byte caps, and gives the lines in the session's first message, fenced as data, each with an evidence reference the agent cites. A run an outside author started never gets them, so their text cannot steer internal log lines into a public pull request. A project with no entry gives no lines, and a source that cannot be read is named with its error code.

A member with a role in the project can also search these sources, when their mount offers a log search, with `edgar logs` or the `logs_query` tool on `/mcp`. See [Search a project's logs](../guides/mcp.md#search-a-projects-logs).

```toml
[[investigate]]
source = "logs"
tracker = "cards"
every_minutes = 15
```

| Key             | Value                   | What it does                                                                                                                                                                                                             |
| --------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `source`        | mount id                | The mount whose logs slot is read. Each entry needs its own source.                                                                                                                                                      |
| `tracker`       | mount id                | The tracker the findings go to.                                                                                                                                                                                          |
| `every_minutes` | whole number, 5 to 1440 | How long each window is. Every worker lines the windows up the same way.                                                                                                                                                 |
| `agent`         | `true` or `false`       | `true`, the default, has the `investigator` agent read the lines. `false` files each kind of error as it is, with no agent. It needs `private = true` on the project's first repository, since the cards show log lines. |

A worker with agent sessions checks the entries every minute and starts one `window.investigate` run for each window that ended at least two minutes ago, once, whatever the number of workers. An entry with `agent = false` starts `window.file` instead. A window missed while no worker ran is skipped.

Before it asks the agent, a run reads the open cards on the tracker that wear the `incident` label. A finding of an incident that is still open is counted on that card, which gets at most one comment a day, with how often the incident was seen since the last comment. Any other finding becomes a new card, which wears the `incident` label; EDGAR records the incident the card tracks when it files it, so the next window finds it. A card filed by an earlier version names its incident in a hidden marker, which EDGAR still reads. A card is filed once a day per incident and assigned to nobody: a retry finds the card the first try filed, and windows that file at the same moment take turns, one per tracker, source and day. The log lines a finding rests on go on its card or comment only when the project's first repository sets `private = true`; otherwise the card shows the finding, how often it was seen and the window, and never a log line. On Linear the card goes to the mount's first team. EDGAR also records each card's source, so a run that works on it is known to work on that source's finding, and the card's text carries no hidden marker. To have EDGAR work an incident card, assign it to EDGAR's account or ask EDGAR in a comment to take it.

A source can say how its cards are filed, as [`edgar-self`](../guides/edgar-self.md#only-open-tickets) does from its options: the team, the person assigned, one more label, and a daily cap of new cards. With a cap, a window files new findings while the window's day, in UTC, has room, and gathers every other new finding onto one collector card for that day, or a comment on it once it is open. A finding on an open card is a comment and never counts.

With `agent = false`, each kind of line that is an error or worse becomes a card of its own, titled with its service and first line, or a comment on its open card. A window files the 10 most seen kinds and names the rest as a gap, unless its source sets a daily cap, which decides instead. Nobody is assigned and no other run starts, so a person picks the card up. The team's agents never see the source of such an entry.

The tracker must be able to file cards and list them by label, as the `linear` tracker can. An entry whose tracker cannot never starts a run: a worker says so once at start, with an `investigate entries not filed` warning that names the entry.

### [releases]

Optional. Without it, a `card.to-pr` run ends when its pull request is merged. With it, the run waits after the merge until the fix runs where the project deploys, then tells the card.

```toml
[releases]
mount = "deploys"
service = "api"
environment = "production"
wait_days = 14
```

| Key           | Type                      | Default        | Meaning                                                                                                 |
| ------------- | ------------------------- | -------------- | ------------------------------------------------------------------------------------------------------- |
| `mount`       | mount id                  | required       | A mounted extension with a `releases` capability, which says which commit a service runs on each fleet. |
| `service`     | text, 1 to 100 characters | required       | The service, by the name that extension knows it under.                                                 |
| `environment` | text, 1 to 40 characters  | `"production"` | The environment the fix must run in.                                                                    |
| `wait_days`   | whole number, 1 to 28     | `14`           | How long to wait for the fix to run before asking the team to check the deploy.                         |

The fix counts as running once every fleet of the environment runs a build that holds the commit the merge put on the base branch. The forge compares the two commits. Each answer is asked once and kept, since it never changes. A service the extension does not know, or one with nothing deployed, is not running. When the extension cannot tell, EDGAR asks again on the next check. Each waiting run is checked once a minute, however many workers run: a worker claims the runs that are due before it asks anything, so no other worker checks them in that minute. Once the fix runs, the card gets one comment: the fix runs in that environment, and since when. A feeder that sets `statuses` also moves the card to `done` then. After `wait_days` without that, the card gets a comment that asks the team to check the deploy. Either way the run ends succeeded, since the merge happened. A run that is already waiting follows the project's `[releases]` as it reads now: change the `mount`, `service` or `environment` and the next pass checks the new place, while the merged commit and the deadline stay those the run started waiting with. A mount with no releases capability stops `edgard` from starting (`error_releases_unmounted`). A merge whose forge names no merge commit ends the run at once, as before.

A feeder item can be a sighting: an incident or report seen again, with when it was seen (`seenAt`), on which build (`seenCommit`), in which environment, and what stays the same across its sightings (`fingerprint`, 1 to 200 bytes). When the card's last run succeeded after this wait, EDGAR first asks whether the fix held. It takes the build from `seenCommit`, or else asks the releases extension what runs in that environment, which counts only when every fleet was deployed before `seenAt`, and the forge compares that build with the fix:

- The build does not hold the fix yet: the fixed card gets a comment, at most one a day, and no run starts. When the fixed run's card writes back nowhere, as with `tracker = "none"`, `edgard` logs the warning `sightings told to no card` with the item, the fixed run and the reason instead.
- EDGAR cannot tell which build it was, for example because the extension did not answer or the environment was deployed again since: the fixed card gets a comment that says why, at most one a day, and no run starts.
- The build holds the fix: the fix did not hold. A new run starts with the trigger key `<mount>:<upstream id>:recurrence:<n>`, its input names the earlier run in `recurrenceOf`, and triage is told the earlier fix did not hold.

When the last run of the sighting's card, or of its `fingerprint`, ended because EDGAR declined the card, no run starts either: the card gets one comment, ever, that says it was reported again, repeats why it was declined and asks whether that decision still holds. A person who wants it worked retries the declined run. Without this, an incident that comes back after its quiet window would be triaged and declined again each time.

An item with a `fingerprint` is matched by it instead of by its upstream id: the card's last run is the newest run of the project, or of the mount when several projects share it, whose item had the same fingerprint and came from the same mount. A log incident that comes back after its quiet window gets a new upstream id, so this is how its fix is found. The log feeders (`docker`, `google-cloud-logging` and `edgar-self`) set `fingerprint` to the incident's kind and `seenAt` to when that kind was last seen, and leave `seenCommit` and `environment` unset, so EDGAR asks the releases extension what ran then. The recurrence's `<n>` is counted over the runs of that fingerprint. Runs started before fingerprints existed carry none, so they are not matched this way. With or without a fingerprint, the retries of those runs count too, so a fix that a retry made is found.

A scanner item can name its findings (`findings`, at most 100 keys of 1 to 500 bytes each), such as a Dependabot alert's repository, advisory and manifest. Once a person's close of the item is delivered, EDGAR keeps the decision for each of them on the mount. A newer record whose findings all have a kept decision, on a mount whose feeder can close findings, is closed again with the same words and reason instead of starting a run, and `edgard` logs it as `renewed`.

A page whose sightings need more than 20 new questions to the extension and the forge waits: its cursor does not move, and the next poll asks again with the answers it already has. A project without `[releases]` treats a sighting as any new version of its card.

A project with `[releases]` also gets release notes: `edgar releases --project <slug>` and the `releases_list` tool. See [Release notes](../concepts/work-items-and-runs.md#release-notes).

### [slot_environment]

Optional. It names the extension that gives each run of the project a running environment, such as a dev stack, so checks and the agent can reach real services.

```toml
[slot_environment]
mount = "acme-stack"
```

| Key     | Type     | Default  | Meaning                                                  |
| ------- | -------- | -------- | -------------------------------------------------------- |
| `mount` | mount id | required | A mounted extension with a `slotEnvironment` capability. |

Once a run's checkout is made and its `[[setup]]` steps ran, EDGAR asks the extension for the run's environment. The extension answers with variables, such as `API_URL=http://127.0.0.1:3001`. Every check of the run, the checks on a copy of the base commit, and the run's agent sessions get them. They never replace a variable EDGAR sets itself, such as `PATH`, `HOME` or a session's model keys. Names are upper snake case, and values hold no line break. Each run asks once; a worker that restarts asks again, and the extension hands back the same environment. When the run's slot is removed, EDGAR gives the environment back, once, so a failed run keeps its environment for as long as it keeps its slot ([`slot_days`](#retention)).

When the extension cannot give an environment, each check of that verify fails with `error_slot_environment_failed`, and the verify fails with that code, never with a silent skip. Like any failed verify, the run tries once more, then waits for a person. The next verify asks the extension again. When the extension refused before it started anything and says a later try may work, as a stack does when another run holds every slot, the verify is `error_slot_environment_busy` instead: the run waits and verifies again on its own, without using up a try, until it gets an environment or reaches its deadline. A revision asked in a pull request thread waits the same way before its checks, and pushes nothing until they ran. A mount with no slot environment stops `edgard` from starting (`error_slot_environment_unmounted`).

Checks and sessions reach only loopback, so the environment's services must listen there. To run a Docker Compose stack for each run without an extension, use [`[stack]`](#stack) instead. A project has one or the other, not both.

### [stack]

Optional. It runs a dev stack for each run of the project, with Docker Compose, from `compose.yaml` in the project folder (`projects/<name>/compose.yaml`). The run's checks and agent sessions get the stack's variables, such as the loopback URL of its API.

```toml
[stack]
pool = 4
stride = 1000
health_timeout_seconds = 600

[stack.environment]
API_URL = "http://127.0.0.1:{port:3000}"
DATABASE_URL = "postgres://acme@127.0.0.1:{port:5432}/acme"
WORKER_PORTS = "{port:9000}-{port:9009}"
WEB_PORT = "{port:8080}"

[stack.needs]
disk_gb = 40
memory_gb = 6

[[stack.screenshots]]
name = "home"
port_variable = "WEB_PORT"

[[stack.screenshots]]
name = "settings-dark"
port_variable = "WEB_PORT"
path = "/settings?theme=dark"
paths = ["web/src/settings/**", "web/src/theme/**"]
```

| Key                      | Type             | Default | Meaning                                                                              |
| ------------------------ | ---------------- | ------- | ------------------------------------------------------------------------------------ |
| `pool`                   | 1 to 16          | 1       | How many stacks of the project can run at once, one per slot. A run leases one slot. |
| `stride`                 | 1 to 10000       | 1000    | How far apart two slots' ports are.                                                  |
| `health_timeout_seconds` | 1 to 3600        | 300     | How long a new stack may take to turn healthy.                                       |
| `environment`            | table of strings | none    | The variables the run's checks and sessions get, as templates.                       |
| `needs.disk_gb`          | whole number     | 0       | The free disk, under `/var/lib`, one more stack needs. 0 checks nothing.             |
| `needs.memory_gb`        | whole number     | 0       | The available memory one more stack needs. 0 checks nothing.                         |

In a template, `{slot}` is the slot's number, from 1, and `{port:N}` is port N moved to the slot: slot 1 uses N, slot 2 uses N plus `stride`, and so on. `{port:A}-{port:B}` is a range. No other placeholder is allowed. Names are upper snake case and cannot start with `COMPOSE_`, `DOCKER_` or `EDGAR_STACK_`. Values hold no line break and no single quote. `edgard` does not start when two slots of the pool would share a port, or a slot would use a port above 65535 (`error_stack_ports_clash`).

Only a run the team started gets a stack: one from a card a team member wrote, or from a feeder that counts its author as the team's (`trust = "team"` or `team_authors`). A run an outside author started fails its verify with `error_stack_untrusted`, since a stack runs the run's code with network access. Once a run's checkout is set up, EDGAR leases the lowest free slot of the pool to the run, starts the stack (`up`), and asks for its health every five seconds until it is healthy. A stack is healthy when every service of `compose.yaml` runs, and is `healthy` when it has a health check, or has exited with 0. Each verify starts the stack's containers anew first, rebuilt from the checkout and with their volumes kept, and waits for health again, so the checks and the screenshots see the change as it is. The lease is kept in the database, so a worker that restarts finds the run's slot again, and no slot is leased twice. Once the run ends, the next slot sweep, within the hour, takes the stack down with its volumes (`down`) and frees the slot, though the run's checkout may stay for a retry; a stack still up when its slot is removed goes down then. A run that waits and has started no agent step for an hour, such as one that follows another change for days, waits for its merge or waits for a person, gives its stack back the same way at the next sweep, so other runs can use the slot; when it resumes, its next session or verify leases a slot and starts a stack again, and waits like any run while the pool is full. A worker that restarted while such a run waited forgets that it gave its stack back, so the run's sessions get the stack again only from its next verify. A `down` that fails is logged as the warning `stack release failed`, with the run, the error code and its full text. When every slot is leased to a run still going (`error_stack_pool_full`), or the host has less free disk or memory than `needs` (`error_stack_room_short`, checked before a new lease), the run waits for a slot: its verify is `error_slot_environment_busy`, and it runs again on its own until a slot is free or the run reaches its deadline. A slot whose run ended without giving it back, as when its worker restarted during the run, is free again. A retry works in the checkout of the run it retries, and with that run's slot and stack: the slot stays leased, and the stack up, while the retry goes, even though the run it retries failed, and its screenshots are taken of that stack. These cases fail the verify with `error_slot_environment_failed`, naming the reason:

- `up` or `health` failed (`error_stack_helper_failed`), with the last line of its output;
- `up` or `health` still ran after 10 minutes, so EDGAR killed it (`error_stack_helper_timed_out`);
- the stack did not turn healthy in time (`error_stack_unhealthy`).

The compose file sees two more variables: `EDGAR_STACK_SLOT`, the slot's number, and `EDGAR_STACK_CHECKOUT`, the run's checkout, so a service can build or mount the run's code. The compose project is `edgar-<project>-<slot>`, so its containers, networks and volumes are the slot's own. Publish every port as `"127.0.0.1:${PORT}:<container port>"`, and use no host network: checks and sessions reach only loopback, and the helper takes down a stack that publishes a port anywhere else (`error_stack_ports_public`). Units and sessions never get Docker: the stack runs on rootless Docker under a dedicated stack user, never as root, through the root-owned stack helper, which only `edgard` calls. See [Self-hosting](../operating/self-hosting.md#dev-stacks).

Each `[[stack.screenshots]]` entry, at most 10, takes a screenshot of one page of the run's stack for the pull request: `name` is the image's name, in lowercase letters, digits and dashes, `port_variable` is a variable of `[stack.environment]` whose value is one `{port:N}`, `path`, `/` by default, is the page on that port, and `paths`, optional, lists up to 20 path globs of the repository, such as `web/**`: the screenshot is taken only when the change touched one of them. Without `paths`, every run of the project takes it. A run left with no screenshot to take starts no browser and adds no Screenshots section. After the checks pass, EDGAR asks the stack for its health once more, then opens `http://127.0.0.1:<port><path>` of the run's own slot in a headless browser, at 1280 by 800, and shows each image in a Screenshots section at the top of the pull request body as `<name>.png`. The browser opens only a port that a container of the stack publishes on 127.0.0.1, and refuses every other host. A run with no stack, such as one an outside author started, gets no screenshots. A screenshot that fails leaves one line that names it with its error code, such as `error_stack_helper_failed` or `error_stack_capture_unreadable`, and the others still show. When the stack is not healthy, or no screenshot could be taken, the body has one line with the error code instead. Neither stops the pull request. Each failure is also logged as the warning `stack screenshot failed`, with the run, the screenshot when only one failed, the error code and its full text, such as the helper's last line of output, so the reason is never lost. Each call to the stack's helper stops when the screenshots' share of the 20 minutes every [evidence provider](../concepts/extensions.md#evidence) has together is nearly over, or when the step stops. To link the images, set `EDGAR_PUBLIC_URL`; see [Extensions](../concepts/extensions.md).

Not yet built: a repair of a running stack, a check that a slot's ports are free before `up`, and screenshots at other window sizes or of a page after a click.

### [extensions.\<mount\>]

Optional. What this project sets for the extension mounted under that id, as one flat table. Each extension says in its guide which keys it takes; one that says nothing takes none.

```toml
[extensions.screenshots]
serve = "npm run preview"
pages = ["/settings"]
```

A key holds at most 64 lowercase letters, digits and `_`, and starts with a letter. A value is a text, a number, a boolean or a list of texts. `edgard` does not start, and `edgar doctor` fails, when no extension with that id takes settings of a project (`error_project_extension_unknown`), or when it does not take the key or the value (`error_unknown_key`, `error_invalid_value`). A run keeps what its project set when it started. Today the [screenshots](../guides/screenshots.md#settings-of-a-project) extension takes settings.

## edgar.config.ts

```ts
import { defineConfig } from '@edgar/core';
import { github } from '@edgar/extension-github';
import { linear } from '@edgar/extension-linear';

export default defineConfig({
  extensions: [
    github({ repos: ['acme/api'] }),
    linear({ teams: ['ENG'] }),
    github(
      { repos: ['acme/oss'] },
      { id: 'oss', environment: { GITHUB_TOKEN: 'OSS_GITHUB_TOKEN' } },
    ),
  ],
});
```

Each entry of `extensions` is a **mount**: an extension factory called with its options. The second argument is optional:

| Field         | Default              | Meaning                                                                                                     |
| ------------- | -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `id`          | the extension's name | The mount id. Use one when you mount the same extension twice. Feeders and trackers name mounts by this id. |
| `environment` | none                 | Reads a variable under another name, such as `GITHUB_TOKEN` from `OSS_GITHUB_TOKEN`.                        |

Rules the loader checks:

- Each entry must come from an extension factory. A plain object is refused.
- A mount id is a lowercase slug. `edgar`, `core`, `system`, `local` and `x` are reserved.
- Each mount id appears once.
- Options must match the extension's schema, and every variable it needs must be set.

At most one mount may have a `secrets` capability: it holds the workspace's secrets, and `edgard` refuses to start with two. With none, the secrets are the variables named `EDGAR_SECRET_<NAME>`, such as `EDGAR_SECRET_ACME_TOKEN` for the secret `ACME_TOKEN`; no other variable is readable as a secret. A remote store reads whatever its own credential allows, so scope that credential. See [Secrets](../concepts/extensions.md#secrets).

EDGAR bundles `edgar.config.ts` with Bun. Every `@edgar/*` import points at the modules of the running EDGAR, so the workspace does not need them installed to run. A workspace that wants its editor and tests to check those imports installs them from npm, as [Use the SDK from npm](../operating/releasing.md#use-the-sdk-from-npm) shows; EDGAR still runs its own copy. Today those are `@edgar/core` and the sixteen built-in extensions: `@edgar/extension-github`, `-linear`, `-slack`, `-claude-code`, `-claude-sdk`, `-codex`, `-google-iap`, `-edgar-self`, `-email`, `-aikido`, `-vanta`, `-uptimerobot`, `-google-cloud-logging`, `-google-cloud-secret-manager`, `-docker` and `-screenshots`. Any other import must be installed in the workspace folder.

`edgar.config.ts` is code that EDGAR runs. Treat it as trusted. See [Security model](../concepts/security-model.md).

The options of each extension are in its [guide](../README.md#guides).

## Agents and skills

### agents/<name>/AGENT.md

A permanent agent: YAML front matter, then the instructions.

```markdown
---
name: reviewer
description: Reviews a change against the card and the checks.
runtime: claude-code
model: sonnet
fallback_model: haiku
effort: high
tools:
  - fs.read
  - fs.search
skills:
  - workspace-rules
memory:
  project: recall
  agent: none
---

# Reviewer

Read the diff and the card. List each finding with the file and the line.
```

| Key              | Default  | Meaning                                                                                                                                                                                                                                                                                                                                                            |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`           | required | Must equal the folder name. Names that start with `edgar-` or `system-` are reserved.                                                                                                                                                                                                                                                                              |
| `description`    | required | 1 to 300 characters.                                                                                                                                                                                                                                                                                                                                               |
| `runtime`        | required | The runtime its sessions run on: a name a mounted extension provides, such as `claude-code`, `claude-sdk` or `codex`, or `edgar`, the built-in one. `edgar doctor` warns of one nothing provides.                                                                                                                                                                  |
| `model`          | required | A model id, or a short name a mounted provider gives one, such as `sonnet`. When two providers have the same short name, the first mounted one counts.                                                                                                                                                                                                             |
| `fallback_model` | none     | A second model on the same runtime, tried once when the model fails the start or first turn of a session. See below.                                                                                                                                                                                                                                               |
| `effort`         | none     | How hard the model reasons: `low`, `medium`, `high`, `xhigh` or `max`. Unset keeps the runtime's own default. `claude-code` passes it as `--effort`, `claude-sdk` as the SDK's `effort` option, and `codex` as `model_reasoning_effort`, which takes the same five levels. The `edgar` runtime does not use it.                                                    |
| `tools`          | `[]`     | At most 32 tools the agent holds: `fs.read`, `fs.search`, `fs.edit`, `shell`, `shell.readonly`, `shell.scratch`, `memory.recall`, `memory.capture`, `logs.read`, and the tools mounts offer, such as `status-page__open_incidents`. It holds none unless it names them. `logs.read` gives a team run the project's log lines; see [[[investigate]]](#investigate). |
| `skills`         | `[]`     | At most 32 skill names, counting the `[agents] skills` of `edgar.toml`. A name comes from the workspace's `skills/` or from EDGAR's own skills.                                                                                                                                                                                                                    |
| `memory`         | required | A map with the two keys below. Write `memory: {}` to take both defaults.                                                                                                                                                                                                                                                                                           |
| `memory.project` | `recall` | `none`, `recall` or `recall+capture`.                                                                                                                                                                                                                                                                                                                              |
| `memory.agent`   | `none`   | `none`, `recall` or `recall+capture`.                                                                                                                                                                                                                                                                                                                              |

When a session fails to start, or its first turn fails before the model wrote anything, because the model is overloaded, limits requests, refuses the sign-in or refuses the task under its provider's usage policy (`error_runtime_overloaded`, `error_runtime_rate_limited`, `error_runtime_unauthenticated` or `error_runtime_refused`), the step plays that turn once more on `fallback_model`, in a new session. Any other failure, and a resumed session, never falls back. When the fallback fails too, the step reports the first failure and names both models. Each agent step's output records the model that answered as `model`, and whether it was the fallback as `fallback`.

The instructions after the front matter hold at most 32 KB. The front matter must be plain YAML: a fence such as `---js` is refused.

The `card.to-pr` workflow runs nine agents by role: `triage`, `analyst`, `planner`, `implementer`, `reviewer`, `bouncer`, `fixer`, `verifier`, and `merger`, which resolves the conflicts of a ready pull request that no longer merges into its base. `card.revise` runs `reviser`, `card.answer` runs `answerer`, `window.investigate` runs `investigator`, and `document.write` runs `writer`, or a variant such as `writer-opus` that the request names. A workspace needs an `AGENT.md` for each agent its workflows run. `edgar init` writes all of them except `writer`: add `agents/writer/AGENT.md` before an extension asks for a document.

### skills/<name>/SKILL.md

```markdown
---
name: workspace-rules
description: The rules every agent of this workspace follows.
---

# Workspace rules

- Propose the next step; the engine decides and acts.
```

| Key           | Meaning                                                                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | Must equal the folder name. `edgar` and names that start with `edgar-` are kept for EDGAR's own skills, which every workspace can use without copying them. |
| `description` | 1 to 300 characters.                                                                                                                                        |

EDGAR reads only the front matter to build its catalog. When a session of an agent that names the skill starts, EDGAR copies the whole skill folder, `SKILL.md` and the files beside it, into the session's home and lists its `SKILL.md` path in the session's instructions, so the agent reads it there. A file the skill refers to must sit inside its folder: a link that leads outside it is refused.

### projects/<name>/skills/<skill>/SKILL.md

A project's own skills, in the same format as the shared ones. Every agent of that project's runs reads all of them, whether or not its `AGENT.md` names them; runs of other projects never see them. Use them for what only one repository needs: its services, how to start it, its test commands, the files that must change together.

A project skill may not take the name of a shared skill or of one of EDGAR's own, and may not be `edgar` or start with `edgar-`; the worker refuses to start, and `edgar doctor` fails the skills line, naming the file.
