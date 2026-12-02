### Added

- An `[[investigate]]` entry takes `agent = false`: each kind of error in the window becomes a card nobody is assigned to, with no agent and no run that works on it. With `edgar-self` as its source, EDGAR opens a ticket for each of its own bugs. See [`[[investigate]]`](docs/reference/configuration.md#investigate).

### Fixed

- A window is read once it ended two minutes ago, so a failed run that ended in the window's last minute is no longer missed.
- A log line on a window's card can no longer close the card's code block or name another incident.
