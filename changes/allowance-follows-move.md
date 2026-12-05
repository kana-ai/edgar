### Fixed

- A card allowed through a pause (`edgar pause allow`) kept its allowance in the project it left when triage moved it, so the run the move started in the other project waited behind the pause. The allowance now moves with the card, and the audit log records it. See [CLI](docs/reference/cli.md#edgar-pause-allow).
