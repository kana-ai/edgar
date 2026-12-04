### Fixed

- A deploy during a pause no longer starts work. A run waiting on a person at a question the new version no longer asks used to be queued again at once, past the pause; it now keeps waiting until new work is resumed. The first check after `edgar resume` closes its wait, or hands it the answer a person already gave. See [Upgrades](docs/operating/upgrades.md).
