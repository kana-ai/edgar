### Fixed

- A run no longer fails at the end of its work because the implementer's notes for the pull request, its commit message or its reason for a skipped proof ran past their length limits. Each is now cut at a word (notes at 2000 characters, the commit message at 72, the reason at 300), and the run goes on to its checks. The implementer is also told the notes limit.
