### Fixed

- Two workers on one host no longer fetch the same repository mirror at the same time. A fetch now holds a lock folder beside the mirror, so the second worker waits for the first to finish, and a lock left by a worker that stopped is taken over after fifteen minutes. Before, two fetches of one mirror could run at once and fail or leave it half written. See [environment variables](docs/reference/environment.md).
