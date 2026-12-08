### Changed

- Minor review findings no longer keep the review loop going. Only blockers and majors, and findings nobody rated, start another fix round. The bouncer now rates each finding it upholds, and its rating wins over the reviewer's.
- A minor finding or a suggestion is fixed only beside a blocker or a major, the first time a round upholds it, in a file the first round's change touched. Every other one is left for later and listed in the pull request under "Minor findings left for later", never as fixed. A round that upholds only minor findings is clean, so its findings are listed, not fixed. A minor finding reworded in a later round counts as new, so it can be fixed then, but it still never starts a round.
- The fixer gets only the findings sent to it, and refuses only when a blocker or a major cannot be fixed.
- `review_passes` now counts the review rounds of the plans before a replan, so a replan no longer restarts the count, though each new plan still gets one fix round.
