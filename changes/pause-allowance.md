### Added

- An Admin can let a pause start one card while every other card stays paused: `edgar pause allow --run-id <id>`, or `POST /v1/pauses/allowances`, allows the card of that run in its project, its first run, its retries and the runs it starts again. Spend caps and a claim hold still apply. `edgar pause disallow` takes it back, and resuming ends it. `edgar pause show` names the card. Each change is in the audit log. See [CLI](docs/reference/cli.md#edgar-pause-allow).
