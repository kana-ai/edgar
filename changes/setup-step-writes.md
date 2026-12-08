### Added

- A `[[setup]]` step can set `writes = "checkout"` to install into the checkout itself, such as `node_modules` or a virtual environment, once per checkout instead of in every check. Such a step must not change a file the repository tracks, or it fails with `error_setup_changed_tracked_files`, and what it creates never enters the run's change. A setup step can also set `timeout_seconds` and `cwd`, as a check does.
