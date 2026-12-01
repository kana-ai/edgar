# Dependency alerts to fixes

GitHub's Dependabot finds a dependency with a known vulnerability. EDGAR reads the alert, upgrades the dependency, runs the checks and opens a draft pull request that a person merges.

## What is in this folder

```text
dependency-alerts/
├── edgar.toml                # workspace and one admin
├── edgar.config.ts           # github twice: the code host, and a feed of Dependabot alerts; claude-code
└── projects/web/edgar.toml   # the repository, its checks (npm ci, npm test) and the alerts feeder
```

## How it works

1. **The feeder reads alerts.** The second `github` mount has `feed: 'dependabot'` and its own id, `github-alerts`. Each alert becomes a work item: the package, the vulnerable range, the fixed version and the advisory link. The advisory text is outside text, so it is fenced as untrusted data.
2. **Intake.** No person wrote an alert, so by default it starts a read-only run. The feeder sets `trust = "team"`, so an alert starts a team run that may open a draft pull request.
3. **The run.** The usual `card.to-pr` steps apply: plan the upgrade, change the lock file in a sandbox, run `npm ci` and `npm test`, review, and open a draft pull request.
4. **A person merges.** Nothing merges by itself. A dismissed or fixed alert closes its item.

## Try it

1. Copy this folder out of the repository.
2. Write `.env`, mode 600:

   ```text
   EDGAR_DATABASE_URL=postgres://edgar:<password>@127.0.0.1:54329/edgar
   EDGAR_APPLICATION_DATABASE_URL=postgres://edgar_application:<password>@127.0.0.1:54329/edgar
   GITHUB_TOKEN=<your GitHub token>
   ANTHROPIC_API_KEY=<your Anthropic key>
   ```

   The token must also read Dependabot alerts, and Dependabot alerts must be on in the repository's settings. See [Dependabot alerts as work items](../../docs/guides/github.md#dependabot-alerts-as-work-items).

3. Run `bun run edgar doctor <folder>` from the root of the repository.

## Read more

- [GitHub](../../docs/guides/github.md)
- [Work items and runs](../../docs/concepts/work-items-and-runs.md#trust)
