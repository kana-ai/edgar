### Added

- An Admin can hold claims before a deploy with `edgar claims hold [--reason <text>]`: no worker claims a run, and runs already claimed or running carry on until they stop or wait. `edgar claims status` shows whether claims are held and how many runs are still claimed or running, and `edgar claims release` lets workers claim again. The hold is kept in the database, so it lasts across worker restarts and new workers keep it too. See [upgrades](docs/operating/upgrades.md#steps).
