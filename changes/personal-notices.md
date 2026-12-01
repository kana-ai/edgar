### Added

- Each person's notification choices are stored: for each event (a run waits for them, a run they started finishes or fails, a key of theirs is refused, their daily summary), whether it reaches them on Slack, by email, or both, with defaults until they change any. A notice for some people is queued once per person and channel they chose, on the same outbox as every other notice, so retries and history stay in one place. Sending, the account routes and the events that queue such notices follow.
