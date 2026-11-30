### Added

- A worker that runs agent steps logs `runs stranded` when it starts if pending, waiting or parked runs belong to a workflow no worker of its release runs, as after a workflow is dropped or renamed, with each workflow, its count and its first run ids. Before, those runs waited with no word. See [Upgrades](docs/operating/upgrades.md).
