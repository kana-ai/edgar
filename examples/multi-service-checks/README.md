# Several services, several checks

One repository holds three services: an API in TypeScript, a worker in Go and a web app. Each has its own tests. EDGAR must run all of them before it opens a pull request.

## What is in this folder

```text
multi-service-checks/
├── edgar.toml                   # workspace and one admin
├── edgar.config.ts              # github and claude-code
└── projects/platform/edgar.toml # one repository, a GitHub feeder, four checks
```

## How checks work

`[[checks]]` lists shell commands. Each one runs in the run's checkout before a pull request opens:

| Rule               | Value                                                               |
| ------------------ | ------------------------------------------------------------------- |
| Checks per project | at most 20                                                          |
| Name               | lowercase with dashes, at most 40 characters, each one different    |
| Command            | 1 to 500 characters; put a longer one in a script in the repository |
| When a run goes on | every required check passed, or the project has none                |

A failed check sends the run back to the implementer with the names and results of the checks. A project with no checks gets a warning from `edgar doctor`.

## Checks by path

A check with `paths` runs only when the change touches a path one of its globs matches, such as `paths = ["web/**"]`. A check with `required = false` is advisory: its failure shows on the run and in the pull request, and does not stop the change. See [`[[checks]]`](../../docs/reference/configuration.md#checks).

For a finer choice than paths, do the selection in a script of your own, as the `changed-only` check does here. The script lives in your repository, so you choose how it finds the changed files and which tests to run.

## Try it

1. Copy this folder out of the repository and change the repository and the commands to yours.
2. Write `.env`, mode 600:

   ```text
   EDGAR_DATABASE_URL=postgres://edgar:<password>@127.0.0.1:54329/edgar
   EDGAR_APPLICATION_DATABASE_URL=postgres://edgar_application:<password>@127.0.0.1:54329/edgar
   GITHUB_TOKEN=<your GitHub token>
   ANTHROPIC_API_KEY=<your Anthropic key>
   ```

3. Run `bun run edgar doctor <folder>` from the root of the repository.

The `card.to-pr` workflow that runs these checks runs only on a worker with agent sessions. See [Sessions and sandbox](../../docs/concepts/sessions-and-sandbox.md).

## Read more

- [Configuration: checks](../../docs/reference/configuration.md#checks-1)
- [Workflows](../../docs/concepts/workflows.md)
