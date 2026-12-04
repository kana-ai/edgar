### Changed

- A card's pull request now shows its history: the change, then one "Code review fixes (pass N)" commit for each review pass, with a line for each finding fixed. Each review round saves its work in a local commit in the run's checkout, and all of them are pushed in one move of the branch after the verifier, so CI runs once. The fixer gives a line for each finding it fixed; a list it gets wrong reads as none and never fails its reply. Pass numbers count the passes saved, so a plan made again or a retry never reuses one.
- A round saves only the paths the checks recorded, as the push does, so a file written after the checks, such as a check's output or a reproduction, stays out of the saved commits. Each saved file keeps its executable mark on the branch.
- What each round changed is scanned for credentials when it is saved, so a credential an earlier round added and a later one removed no longer reaches the pushed history. A protected path an earlier round touched is asked about before the pull request, as a path in the final change is.
- A round stops the run with `error_history_rewritten` when the checkout is not at the commit the round before saved, as when something else committed in it.
- A retry from a stage past the checkout, such as the review, now works in the checkout of the run it retried, with its work and saved commits, so it goes on from the last round. It is refused with `error_run_retry_busy` while another run of the same retry chain has not ended, and with `error_retry_checkout_gone` once that checkout is gone; retry from the start then.
- The GitHub forge can close a pull request without merging it, and takes one already closed or merged as done, also when it was merged while the close was on its way.
- Do not roll back below this version while a run that saved a review round is unfinished: an older version cannot read the saved commit and the pass count its checkout stores, and would fail the run. Roll forward instead.

A run waiting at a deploy goes on: its stored state reads as before, and a run that saved no round yet pushes its change as one commit.
