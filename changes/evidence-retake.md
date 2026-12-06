### Changed

- When `card.to-pr` pushes a CI fix, catches a pull request up with its base, or takes over a push a revision or a review handed it, it collects evidence, such as screenshots, again, before the verifier's second look, so the pull request and the run's page show what the pull request holds now. Each section names the commit it was taken of.
- Every section of evidence names the commit it was taken at, the first ones too. When the pushes since changed no path a provider draws with, the pictures stay and the body says the later pushes changed nothing they show; an evidence provider tells this with the new optional `draws`.
- When a person or the repairs limit stops a CI repair that pushed, `card.to-pr` takes the pictures of the pushed head and writes them into the body before the run ends.
- Rolling back to a release before these steps fails the runs that recorded `retake`, `retake-stop` or `collect` with `error_run_workflow_changed`.
