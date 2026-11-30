### Fixed

- A run's state now changes only along the moves the engine allows, even when a write goes around the engine: the database refuses any other change, and the engine refuses one before it writes anything.
- Cancelling a parked run works. Before, it failed because the run kept its park reason.
