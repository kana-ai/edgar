### Fixed

- A finding of a batching feeder no longer joins a batch run that a worker already took and that went back to the queue, such as after a restart. Such a run had already planned without it, so the finding was carried but never worked. The finding now starts a new batch.
