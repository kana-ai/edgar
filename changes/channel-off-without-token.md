### Changed

- An extension's chat channel may now offer nothing when its own settings leave listening off. The Slack extension listens only when `SLACK_APP_TOKEN` is set, as before, but the daemon no longer reads that variable itself.
