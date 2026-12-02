### Fixed

- Workers that start at the same time no longer stop with `error_database_unexpected` and start again. Each one sets the application role's login, and they now take turns.
