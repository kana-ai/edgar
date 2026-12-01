### Added

- A feeder can set `pause_after_nothing`, from 1 to 50. Once that many of its cards in a row end without a change, their newest run, retries counted, failed or was cancelled, EDGAR pauses the feeder and sends one `unhealthy` health notice that names the project, the feeder's mount and the count, and says to run `edgar feeds resume` once the cause is fixed. A feeder that keeps sending cards EDGAR cannot act on stops spending runs on them. After a resume, only cards that end later count. Without the key, nothing changes. See [`[[feeders]]`](docs/reference/configuration.md#feeders).
