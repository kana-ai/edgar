### Fixed

- A worker that claims nothing in a pass, because every slot is taken or the database failed, now goes on after the project it claimed last. Before, a full worker started over at the first project, so one project could be worked to its end before the next equally urgent one. See [work items and runs](docs/concepts/work-items-and-runs.md).
