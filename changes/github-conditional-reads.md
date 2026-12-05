### Changed

- The GitHub extension sends a read it made before as a conditional request, with the ETag of its last answer. An answer that did not change comes back as a 304, which GitHub does not charge, so checking a pull request that waits for its merge costs nothing while nothing on it changes. See [GitHub limits](docs/guides/github.md#limits).
