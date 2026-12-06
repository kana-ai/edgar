### Fixed

- While new work is paused, a card the pause lets start now also starts the runs of its change in other repositories. Before, the part of a change planned for a second repository waited in the queue with no step, because the card was allowed only in the project that planned it. Now the card gains the same allowance in each part's project and keeps its own, as it already did when it moved to another project. See [`edgar pause allow`](docs/reference/cli.md#edgar-pause-allow).
