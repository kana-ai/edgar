### Added

- When triage checks that a scanner finding is wrong, or names what the code does not use, EDGAR asks a person whether to close it in its scanner, and closes it only when they choose to. Before, the run ended and asked someone to close it by hand. It works on each mount with `upstream: true`. See [Aikido](docs/guides/aikido.md#close-a-finding-on-a-persons-word), [Vanta](docs/guides/vanta.md#close-a-finding-on-a-persons-word) and [Dependabot alerts](docs/guides/github.md#close-an-alert-on-a-persons-word).
