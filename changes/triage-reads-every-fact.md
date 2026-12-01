### Fixed

- Triage no longer hands a card to a person because one fact in its answer was malformed. Each fact is read on its own: one that cannot be read is left out, and a decline that rests on it is worked instead, as a decline on a fact Edgar cannot check already was. A triage reason past 1000 characters is cut at a word instead of failing the answer.
