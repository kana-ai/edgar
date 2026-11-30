### Added

- A feeder can set `silent_after_days`, from 1 to 365. When it finds no new item for that many days, EDGAR sends one `unhealthy` health notice that names the project, the feeder's mount and the days, and asks to check its credentials and the source it reads, since a feed that goes quiet has usually lost its credentials or its source. It is sent once per silence, and a new item ends the silence. A paused feeder is not told. Without the key, nothing changes. See [`[[feeders]]`](docs/reference/configuration.md#feeders).
