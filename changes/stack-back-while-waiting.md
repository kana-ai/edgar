### Changed

- A run that waits with nothing running for an hour, such as one waiting for its merge, for a person, or following another change, now gives its dev stack back so other runs can use the slot. It starts a stack again before its next session or verify. Before, such a run kept its stack, and with it a slot of the pool, for as long as it waited.
