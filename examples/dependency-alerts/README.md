# Dependency alerts to fixes

> **Needs the Dependabot feeder, not built yet.** This page is a design walk-through. The `github` extension reads issues today, not Dependabot alerts. The files in this folder are valid today: they mount GitHub and Claude Code and set the checks. The feeder below is the part that is missing.

GitHub's Dependabot finds a dependency with a known vulnerability. EDGAR should read the alert, upgrade the dependency, run the checks and open a draft pull request that a person merges.

## What is in this folder

```text
dependency-alerts/
├── edgar.toml                # workspace and one admin
├── edgar.config.ts           # github and claude-code, as they exist today
└── projects/web/edgar.toml   # the repository and its checks: npm ci, npm test
```

## How it would work

1. **A feeder reads alerts.** A new `feeder` capability in the `github` extension would read the repository's Dependabot alerts, one page per poll. Each alert would become a work item: the package, the vulnerable range, the fixed version and the advisory link. The advisory text is outside text, so it would be marked untrusted and fenced like any card.
2. **Intake.** An alert has no human author. With today's trust rules, an item whose author has no grant starts a read-only run. A Dependabot feeder would need a rule for this, for example a bot account listed as part of the team.
3. **The run.** The same `card.to-pr` steps apply: plan the upgrade, change the lock file in a sandbox, run `npm ci` and `npm test`, review, and open a draft pull request.
4. **A person merges.** Nothing merges by itself.

The project file would then gain:

```toml
[[feeders]]
mount = "github"
name = "dependabot"
workflow = "card.to-pr"
```

That entry is valid today, but it would feed GitHub issues, not alerts, so it is left out of this folder.

## Try what exists today

1. Copy this folder out of the repository.
2. Write `.env`, mode 600:

   ```text
   EDGAR_DATABASE_URL=postgres://edgar:<password>@127.0.0.1:54329/edgar
   EDGAR_APPLICATION_DATABASE_URL=postgres://edgar_application:<password>@127.0.0.1:54329/edgar
   GITHUB_TOKEN=<your GitHub token>
   ANTHROPIC_API_KEY=<your Anthropic key>
   ```

3. Run `bun run edgar doctor <folder>` from the root of the repository.

## Read more

- [GitHub](../../docs/guides/github.md)
- [Work items and runs](../../docs/concepts/work-items-and-runs.md#trust)
