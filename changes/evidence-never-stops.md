### Fixed

- An evidence provider that throws or takes too long no longer stops a pull request. Before, a throw failed the run, and a provider still working after 25 minutes was asked again until the run's deadline, which then failed the run. The providers now have 20 minutes together, in even shares, and one that throws or is late leaves a one-line note with `error_evidence_threw` or `error_evidence_late`. See [Evidence](docs/concepts/extensions.md#evidence).
