### Fixed

- A pull request whose checks all passed is marked ready again when GitHub cancelled an earlier run of one of its checks, as it does when a workflow starts again for the same commit. EDGAR read the cancelled run as a failure. It now reads only the newest run of each check, as GitHub does for required checks.
