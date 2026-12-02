### Fixed

- A card no longer runs again by itself after a retry of its run from a later stage ends. EDGAR compared the card with what the retry stored, which is that stage's state and not the card, so any later write on the card, even EDGAR's own comment, read as an edit and started a run. For a card that names its request, such as a pull request's review, the same mistake cancelled a retry that was waiting on a person. EDGAR now compares with the card the retried run began with. See [work items and runs](docs/concepts/work-items-and-runs.md).
