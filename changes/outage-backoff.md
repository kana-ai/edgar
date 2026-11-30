### Fixed

- A step that keeps hitting an outage no longer tries again about once a second until its run's deadline. The wait started over after each outage, so it never grew past the first one. Each outage of a step now waits about twice as long as the one before, up to 30 seconds, and the run's journal names the step and the error code of each wait, so a run that keeps waiting shows why. See [workflows](docs/concepts/workflows.md).
