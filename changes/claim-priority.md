### Added

- An urgent card is now worked first. Each run has a priority, `urgent`, `high`, `normal` or `low`, read from the Linear issue's priority or from a GitHub label `priority:urgent`, `priority:high` or `priority:low`. A worker claims the most urgent run first, then the one waiting longest, and projects of equal priority still take turns. The pause, the spend caps and every concurrency cap still hold, and runs stored before are normal. See [which run is claimed first](docs/concepts/work-items-and-runs.md#which-run-is-claimed-first).
