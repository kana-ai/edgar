### Fixed

- `edgar doctor` no longer fails `model prices` on a new database that `edgard` has not migrated yet, so the [quickstart](docs/get-started/quickstart.md) passes as written. The check is skipped until `edgard` applies the migrations on its first start.
