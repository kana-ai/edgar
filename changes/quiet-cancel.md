### Changed

- A run that fails, runs out of time or is parked no longer posts a message of its own in a chat channel, or mails an email mount's `to` addresses, when it never posted a thread. `ended` in an email mount's `on` list no longer sends anything to the team mailbox. The person who started the run is still told on the channels they chose. Its card says why it stopped, and its thread, when it has one, hears it there. See [Work items and runs](docs/concepts/work-items-and-runs.md).

### Added

- A run can be stopped quietly: `edgar runs stop <runId> --expected-version <n> --quiet true`, or `quiet: true` on `POST /v1/runs/:runId/cancellations`, stops it without a comment on its card, an update in its thread or a message to the person who started it. Use it to clear out runs nobody needs any more. See [CLI](docs/reference/cli.md#edgar-runs-stop).
