### Changed

- Each model provider extension now says how its credentials are limited: whether a limit holds per model, and when a limited credential may be tried again, read from its own rate-limit headers. EDGAR reads `retry-after` first, then the provider's reset, as before; rests are unchanged.
