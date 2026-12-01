### Fixed

- The dependency-alerts example names its forge, so `edgar doctor` no longer refuses it for mounting two GitHub forges. The GitHub guide now says that every `github` mount is a forge.
- The docs now say that `edgar init` writes no `writer` agent for `document.write`, and that a pull request review pushes approved fixes to that pull request's own branch. They also describe public share links, which `/health` reports, the database connections each worker opens, and every stage name `[stages]` takes.
