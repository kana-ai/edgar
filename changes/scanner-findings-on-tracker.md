### Added

- A run started by a scanner or log finding, such as an Aikido issue, a Dependabot alert or a log incident, now shows on your tracker, as earlier versions did. When the finding's feeder sets `tracker` to another mount, such as `linear`, EDGAR files one card there for the run, with the finding's title and link but not its body, and the run's comments and labels go to that card. Before, those writes targeted the finding's own id on the tracker, so a scanner feeder could only use `tracker = "none"`. See [configuration](docs/reference/configuration.md#feeders).
