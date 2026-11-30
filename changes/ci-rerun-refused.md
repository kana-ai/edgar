### Fixed

- A CI check that fails on a pull request no longer fails its run for good with `error_github_denied`. EDGAR now reruns a failed GitHub Actions check through its job, since GitHub lets an app rerequest only its own check runs; this needs the App's Actions read and write permission. When GitHub still refuses a rerun, the check counts as failed for real and goes to the `fixer` agent by name. See [GitHub](docs/guides/github.md).
