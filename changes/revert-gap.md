### Fixed

- A push after the first one no longer leaves an earlier change on the branch when the fix put that file back. The CI fix of a card's pull request, and every push of a pull request review, used to send only the files that differ from the base, so a file an earlier push or the pull request's author changed and the fix restored kept that change, and a file they added and the fix removed stayed. Each such push now sends those files too: as the base has them, or as a deletion for a file the change had added. A merge commit, whose tree starts from the base it merges, needs none of them.

A run waiting at a deploy goes on: a run that pushed or checked out a pull request before this release keeps no list of what the branch changes, so its next push sends only the files that differ from the base, as before.
