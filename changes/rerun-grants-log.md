### Fixed

- Extensions' log lines now reach edgard's log. Before, `edgard` gave mounts no log, so lines such as an email that could not be remembered or a Slack reminder that was not posted were dropped.
- Each rerun of a pull request's check now logs a `github rerun` line: the path it took (`actions.rerun_job`, `checks.rerequest`, or `refused`), the GitHub App installation's grants on Actions and Checks, and the failure's code. It tells why a rerun was accepted or refused.
