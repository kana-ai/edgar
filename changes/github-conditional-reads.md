### Changed

- The GitHub extension sends a read it made before as a conditional request, with the ETag of its last answer. An answer that did not change comes back as a 304, which GitHub does not charge. Each mount's capability keeps at most 2 MiB of answers in each worker, none over 256 KiB, dropping the least recently used first. Workers share the checks of waiting runs, so a read is free only on a worker that read it before: with 8 workers the saving is small until each worker has read each run once. See [GitHub limits](docs/guides/github.md#limits).
