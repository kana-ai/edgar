### Fixed

- When the workspace reaches its daily or monthly money cap, EDGAR now says so once for that day or month, in an `unhealthy` health notice: what was spent, which cap, and that no new run starts until the next UTC day or month. Before, new runs waited without a word. See [configuration](docs/reference/configuration.md#limits).
