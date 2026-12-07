### Fixed

- A step that keeps failing with an outage now waits it out for at most 2 hours, counted from its first wait since the step last made progress, then fails as exhausted with the last outage, so the run ends and says why instead of waiting until its deadline. A failure that never passes on its own, such as a checkout git cannot read, kept runs waiting for hours before. Outages that progress separates, such as two short ones in a long agent session, do not add up, and rate-limit waits keep their own limit. See [Workflows](docs/concepts/workflows.md#how-a-step-survives-a-crash).
