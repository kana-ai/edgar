### Changed

- In a review round after a fix, the bouncer no longer works out again how to reproduce a finding the last round already reproduced. When a finding has the same file and summary as one the last round upheld, ignoring case, spacing and trailing punctuation, and the fix changed neither that file nor any file its evidence names, the bouncer's prompt lists it under recorded reproductions with that evidence. The bouncer runs the recorded command again in its throwaway copy, and upholds the finding with the new output when it shows the same problem. Anything else, or a command that names nothing to run, writes outside the copy or only works in the original checkout, means a full reproduction, so a recorded command can only uphold a finding, never drop it. The bouncer is now asked to name the exact command first in its evidence, then what it showed. Each round after a fix keeps the paths of up to 100 files the fix changed. The reviewer's prompt and how the review loop decides it is stuck do not change.

### Upgrade

- Do not roll back below this release while a run is in its review loop. A review round now keeps the paths of the files the last fix changed, and an older release reads that state strictly, so it rejects the state and the run cannot go on. Let those runs finish first.
