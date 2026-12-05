### Fixed

- A deploy during a pause no longer starts work the pause holds back. Adopting a waiting run into the new version raised its epoch, and the pause let any run with a raised epoch through as if it were under way. The pause now lets a run through only once it has started a step, and its status counts every run that never started as waiting. See [CLI reference](docs/reference/cli.md).
