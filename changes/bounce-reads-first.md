### Added

- A `bounce_reads_first` knob under `[workflows."card.to-pr"]`. Set it to `true` and the bouncer decides each finding by reading the code and the diff first, and reproduces it in a throwaway copy only when reading cannot decide it. Its prompt gives the base commit to read the change against and how many files and lines the diff changes, so it does not build the diff again. Each finding it upholds still carries its evidence. It is `false` by default, and the bounce prompt is then the same as before.
