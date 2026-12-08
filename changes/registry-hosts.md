### Added

- A workspace can name the package registries its agent sessions, checks and setup steps reach, with `[sandbox] registry_hosts` in `edgar.toml`, such as a private package mirror. Without the key, the registries stay the eight EDGAR reached before. An older EDGAR refuses a workspace file that has this key, so remove it before rolling back.
