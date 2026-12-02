### Fixed

- A retry's decision now outlives the run it retried. When the retention purge deleted a run older than the kept days, a retry of it lost its link to the card, so the card's next version or sighting started a new run even though the retry had declined it days before. A retry left without the run it retried is now found by its own card or fingerprint. One partial index keeps that lookup fast.
