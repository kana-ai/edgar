### Changed

- A run whose pull request merged and that only waits for its fix to deploy gives back its slot, and with it its slot environment and dev stack, at the next sweep instead of holding them until the deploy.
