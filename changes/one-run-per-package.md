### Fixed

- Two scanner findings about the same package in the same repository no longer end in two pull requests. Dependabot alerts and Aikido open source findings name each package they are about with its ecosystem. A finding rides the waiting batch of its feeder that already fixes all of its packages, whatever its kind, and triage sees which packages and paths the project's other runs change, so it ends a finding that another run fully covers. See [fix targets](docs/reference/configuration.md#feeders).
