### Fixed

- A run whose checks need a dev stack while every stack slot of its project is taken, or while the host lacks room for one more stack, now waits for a free slot. Before, the full pool counted as a failed check: the agent reworked correct code and then asked a person whether to stop. The run page names `error_slot_environment_busy` while it waits. See [stacks](docs/reference/configuration.md).
