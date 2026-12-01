### Fixed

- A retry from a run's page or `edgar runs retry` decides again whether the run's item comes from the team, by the grants as they stand at the retry. A retry used to keep what intake decided, so adding an author's `github_id` to their grant did not help: the retry stayed read-only and failed the same way. A grant removed since now makes the retry read-only. A retry from a later stage whose trust changed is refused with `error_run_trust_changed`; retry from the start.
