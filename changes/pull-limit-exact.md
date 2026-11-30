### Fixed

- `prs_per_hour` and `prs_per_day` now hold when several runs reach the limit at the same moment. Each count now waits for the one before it, and also counts the runs it let through whose pull request is still being opened, so two runs can no longer both open one over the limit.
