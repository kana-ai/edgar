### Added

- `edgar doctor` checks the dev stack helper when a project sets `[stack]`: that it can be run, and that `/etc/edgar-sessions.conf` sets `WORKSPACE_ROOT`, `STACK_POOL_SIZE` and `STACK_USER`. Before, a missing key showed up only when every round of a run failed.
