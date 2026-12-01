### Fixed

- A run that finds every stack slot of its project leased to another run, or the host short of the room its stack needs, now waits and verifies again on its own until a slot is free (`error_slot_environment_busy`). Before, it failed its checks as unavailable, tried once more, then stopped to ask a person. The log line of a failed slot environment now says why. See [`[stack]`](docs/reference/configuration.md#stack).
