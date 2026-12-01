### Added

- Admins can turn on reminders for runs that wait on a person in Settings › Reminders: how long before the first reminder, how often after it until someone answers, and quiet hours with no reminders. They are kept in a new optional `[reminders]` table of `edgar.toml`, off unless set, and quiet hours follow `EDGAR_TIME_ZONE`, which `edgard` now reads too. Each reminder is queued once for the person who started the run, on the channels they chose in Settings › Notifications, as a Slack direct message or an email. See [configuration](docs/reference/configuration.md#reminders).
