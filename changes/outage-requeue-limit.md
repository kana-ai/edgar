### Fixed

- A step that keeps failing with an outage is now tried at most 120 times, about half an hour of waiting, then fails as exhausted with the last outage, so the run ends and says why instead of waiting until its deadline. A failure that never passes on its own, such as a checkout git cannot read, kept runs waiting for hours before. Rate-limit waits are counted apart and are unchanged. See [Workflows](docs/concepts/workflows.md#how-a-step-survives-a-crash).
