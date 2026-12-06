### Changed

- The bouncer's prompt now carries what EDGAR already knows about the change, in every review round, the rounds after a fix and a revision's included: the base commit to read the change against with `git diff`, the size of the change's whole diff, the paths of the files it changes, and each of the project's checks with its command, the folder it runs in and how it did on that exact tree. It asks for one throwaway copy and one install of the dependencies for all the findings, the narrowest command that shows each one, long output filtered to its end or the failing test, and no reading of the session's own transcript or logs. Every finding is still reproduced as before. The bouncer is told that a passing check does not disprove a finding. What stays the same from round to round now comes first in the prompt, through the reply format, and the change, the checks, the findings, the earlier rounds and what the fixer changed come last.
- A changed file whose name git quotes, such as one with a non-ASCII character or a tab in it, is now read by its real name everywhere EDGAR reads a diff: the size of a change, the notes a review puts on lines, and the credential scan's findings.

### Upgrade

- Do not roll back below this release while a run is in its review loop. Its state now keeps the paths of the files the change touches, and an older release reads that state strictly, so it rejects the state and the run cannot go on. Let those runs finish first.
