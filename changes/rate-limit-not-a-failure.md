### Fixed

- A feed poll that a rate limit refused no longer counts as a failure, so it no longer sends the `unhealthy` health notice that a feed failed three polls in a row. The feed is polled again when the limit resets, at least one poll interval and at most an hour later. A check of a waiting run that a rate limit refused does not count toward the failed checks that keep why the run cannot be checked either. Other failures count as before. See [health notices](docs/guides/email.md#health-notices).
