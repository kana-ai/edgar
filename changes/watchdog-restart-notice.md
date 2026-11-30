### Added

- A worker that systemd's watchdog restarted now says so. After the restart it queues one `unhealthy` health notice, "A worker of EDGAR <release> was restarted because it stopped answering its watchdog.", so a person learns that it was stuck or cut off from its database. Before, the restart went unnoticed. It needs three new lines in the worker's unit, which pass the reason for the last stop to the next start as `EDGAR_WATCHDOG_KILLED`. See [self-hosting](docs/operating/self-hosting.md#5-systemd-units).
