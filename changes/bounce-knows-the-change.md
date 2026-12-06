### Changed

- The bouncer's prompt now carries what EDGAR already knows about the change, in every review round, the rounds after a fix and a revision's included: the base commit to read the change against with `git diff`, the size of the change's whole diff, the paths of the files it changes, and each of the project's checks with its command, the folder it runs in and how it did on that exact tree. It asks for one throwaway copy and one install of the dependencies for all the findings, the narrowest command that shows each one, long output filtered to its end or the failing test, and no reading of the session's own transcript or logs. Every finding is still reproduced as before. What stays the same from round to round now comes first in the prompt, and the findings, the earlier rounds and what the fixer changed come last.

### Upgrade

- Do not roll back below this release while a run is in its review loop: an older release refuses the changed paths its state now keeps. Let those runs finish first.
