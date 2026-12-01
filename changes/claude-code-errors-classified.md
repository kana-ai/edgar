### Fixed

- When a Claude Code session stops with an error during execution, EDGAR now reads the errors it lists. An overloaded or rate-limited model is retried later instead of failing the run, and any other error is shown in the run's failure instead of only "error_during_execution".
