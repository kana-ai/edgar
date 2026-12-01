### Fixed

- A revision asked in a pull request thread now waits for a free stack slot before its checks, as a card run's verify does (`error_slot_environment_busy`). Before, it answered that the checks did not pass and left the change unpushed. See [`[stack]`](docs/reference/configuration.md#stack).
