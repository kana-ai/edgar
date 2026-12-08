### Changed

- A change to `edgar.toml` through the API, the console or `edgar settings apply` is kept in the audit log before the file is written. When the audit log cannot keep it, for example while the database is down, the change is refused and the file stays as it was. Before, the file was written anyway and the change was missing from the audit log.
