### Changed

- A card's pull request now shows its history: the change, then one "Code review fixes (pass N)" commit for each review pass, with a line for each finding fixed. Each review round saves its work in a local commit in the run's checkout, and all of them are pushed in one move of the branch after the verifier, so CI runs once. The fixer gives a line for each finding it fixed.
- What each round changed is scanned for credentials when it is saved, so a credential an earlier round added and a later one removed no longer reaches the pushed history. A protected path an earlier round touched is asked about before the pull request, as a path in the final change is.
- A round stops the run with `error_history_rewritten` when the checkout's history no longer holds the commit the round before saved.
- A retry from a stage past the checkout, such as the review, now works in the checkout of the run it retried, with its work and saved commits, so it goes on from the last round.
- The GitHub forge can close a pull request without merging it, and takes one already closed or merged as done.

A run waiting at a deploy goes on: its stored state reads as before, and a run that saved no round yet pushes its change as one commit.
