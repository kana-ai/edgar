### Fixed

- A slot that a retry worked in is judged by its newest retry. Once the retry succeeds, or merges and waits only for its deploy, the slot goes at the next sweep instead of `slot_days` after the first run failed. A retry still going keeps its slot, however long ago the first run failed, where before the sweep could remove its checkout while it ran.
