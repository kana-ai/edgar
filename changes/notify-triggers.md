### Added

- People now get the personal notices they choose in Settings › Notifications for a model key of their own and for their daily summary. When a provider refuses or limits one of their own model keys while a run uses it, they hear it once a day at most for each provider and state, without the key's value. A person who turns on Daily summary gets, in the 09:00 hour of `EDGAR_TIME_ZONE` (UTC by default), how many of their runs finished or failed in the last 24 hours and how many wait on them now, and nothing on a day with nothing to say. `edgard` now reads `EDGAR_TIME_ZONE`.

### Changed

- Linking a Slack account in Settings › Notifications now sends a direct message on Slack to confirm it, and keeps the link only once Slack took that message; when Slack refuses it, the link is refused with the reason.
