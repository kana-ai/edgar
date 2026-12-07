### Added

- An agent can search a Google Cloud project's logs for a text with the read-only tool `google-cloud-logging__search`, within a window of up to 7 days back, newest first, at most 200 entries. A mode must list the tool in `[modes]` for a session to hold it. See [Google Cloud Logging](docs/guides/google-cloud-logging.md#log-search-for-agents).
