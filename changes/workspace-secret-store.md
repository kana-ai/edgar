### Added

- Extensions can read the workspace's secrets through `context.secrets`, one store per workspace. It is the host's environment, limited to variables named `EDGAR_SECRET_<NAME>`, unless one mount provides a `secrets` capability; two such mounts stop `edgard` at startup with `error_secret_providers_many`. A remote store reaches whatever its own credential can read, so scope that credential. `edgar doctor` names the store in use on its `secrets` line. An extension that keeps secrets outside the environment is not yet built. See [extensions](docs/concepts/extensions.md#secrets).
