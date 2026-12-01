### Added

- Settings › General now shows the workspace the way people know it. `workspace.title` in `edgar.toml` is the name people read, set from the Name field; the slug in `workspace.name` is shown read-only, since it names the workspace in the CLI. The page also shows the public address (`EDGAR_PUBLIC_URL`), the default time zone with its offset from UTC (`EDGAR_TIME_ZONE`), and the release that is running. See [configuration](docs/reference/configuration.md).
