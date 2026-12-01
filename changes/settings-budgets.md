### Added

- Settings › Budgets, for Admins. It shows and changes the workspace's daily, monthly and per-run spending limits for model calls, says that new work waits when the daily budget runs out, and shows what runs spent since midnight against the daily budget. Times use UTC, the day the limits count in. A per-run budget above the daily budget is refused before saving.
- `[limits] run_usd` in `edgar.toml`: the money cap each new run gets, in dollars, never above `daily_usd`. A run that reaches it stops and asks a person. Absent, runs have no money cap, as before.
