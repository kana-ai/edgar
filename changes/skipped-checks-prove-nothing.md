### Fixed

- A CI check that skipped, or ended neutral, no longer counts as passed. EDGAR never marks a pull request ready on skipped checks alone: it waits for a check that ran, up to `ci_wait_minutes`, and before deciding ready on a first head it waits a while for the checks that ran on the newest pull request merged into the same base. When nothing ran by then, readiness rests on EDGAR's own checks, and the pull request and the card say plainly that no tests ran in CI.
