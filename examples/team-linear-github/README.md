# Team on Linear and GitHub

A team plans work in Linear and keeps code on GitHub. A card labelled `edgar` in the `ENG` team becomes a reviewed draft pull request on `acme/api`, and a person merges it.

> **Status.** Every file here passes `edgar doctor` today. But the `card.to-pr` workflow is not loaded by `edgard` yet, so the feeder in this example is not polled. The README of the repository lists what is not yet built.

## What is in this folder

```text
team-linear-github/
├── edgar.toml                 # workspace, access grants, two slots per worker
├── edgar.config.ts            # linear, github and claude-code
├── projects/api/edgar.toml    # the repository, the Linear feeder, two checks
├── agents/<role>/AGENT.md     # every agent the workflows run
└── skills/team-rules/SKILL.md # rules every agent reads
```

## The story, step by step

1. **Grace files a card.** She is an `operator` in `[access]`, so her card starts a team run. A card from Linus, a `viewer`, would start a read-only run: EDGAR would post a plan as a comment and stop.
2. **The Linear feeder reads it.** Every 60 seconds it reads issues of team `ENG` with the label `edgar`.
3. **Triage.** The `triage` agent decides whether this is work. If not, the run ends with its reason.
4. **Plan.** The `planner` agent writes the plan. EDGAR freezes the card and the settings, so a later step refuses if they change underneath.
5. **Implement.** EDGAR makes a fresh checkout of `acme/api` at `main`. The `implementer` agent changes the code in a sandbox. For a card labelled `bug`, its new test must fail on `main`.
6. **Verify.** EDGAR runs `unit-tests` and `types`. A failure goes back to the implementer.
7. **Review.** The `reviewer` lists findings. The `bouncer` keeps only those it can reproduce. The `fixer` fixes them, and EDGAR verifies again.
8. **Draft.** EDGAR pushes a branch and opens a draft pull request with the GitHub token. No agent ever holds that token.
9. **CI and ready.** EDGAR waits for up to three CI cycles, then marks the pull request ready.
10. **Merge.** A person merges it. EDGAR waits up to 14 days, then ends the run. If another merge makes the pull request conflict with `main` first, EDGAR merges `main` into it, the `merger` agent resolves the conflicts, and EDGAR checks and pushes the merge commit, then waits again.

The feeder names no `tracker`. Today `edgard` does not write back to a mount it feeds from, so Linear gets no comments from this run. See [Configuration](../../docs/reference/configuration.md#feeders).

## Try it

1. Copy this folder out of the repository, for example to `$HOME/acme`.
2. Write `.env` next to `edgar.toml`, mode 600:

   ```text
   EDGAR_DATABASE_URL=postgres://edgar:<password>@127.0.0.1:54329/edgar
   EDGAR_APPLICATION_DATABASE_URL=postgres://edgar_application:<password>@127.0.0.1:54329/edgar
   LINEAR_API_KEY=<your Linear key>
   GITHUB_TOKEN=<your GitHub token>
   ANTHROPIC_API_KEY=<your Anthropic key>
   ```

3. Change the emails, the team key, the label and the repository to yours.
4. Run `bun run edgar doctor "$HOME/acme"` from the root of the repository.

Agent sessions need a Linux worker. See [Self-hosting](../../docs/operating/self-hosting.md).

## Read more

- [Linear](../../docs/guides/linear.md), [GitHub](../../docs/guides/github.md), [Claude Code](../../docs/guides/claude-code.md)
- [Workflows](../../docs/concepts/workflows.md)
