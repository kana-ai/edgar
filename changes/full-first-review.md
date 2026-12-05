### Added

- A `full_first_review` knob under `[workflows."card.to-pr"]`. Set it to `true` and round 1 asks the reviewer for every finding it can see, not only the first few, and each round after a fix reviews only what the fixer changed since the round before. A round like that which finds nothing is followed by one full review of the whole change before the verifier, and what that review upholds goes to the fixer. Every round still counts toward `review_passes`, and the last round it allows always reviews the whole change, so the full review never adds a round past it. The changes are read against the commit the round before saved, so it needs a sandbox that protects the checkout's history; under any other, or when that commit cannot be read, the round reviews the whole change. It is `false` by default, and the review prompts are then the same as before.

### Fixed

- A review round on the same tree as a round that upheld nothing, such as the round after a review that could not read the change, no longer stops the loop as no progress when it upholds findings: no fixer ran between them. Whether findings repeat or shrink is also measured against the last round that upheld some.
