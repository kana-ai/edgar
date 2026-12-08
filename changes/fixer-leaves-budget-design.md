### Changed

- The review loop no longer runs on and on over a major finding that a small fix cannot remove. The fixer makes the smallest fix inside the approved design, and is told how much the change may still grow. A finding that does not fit that budget, or needs a change to the approved design, the fixer leaves, with that cause. Edgar never sends it again, and lists a left blocker or major under "Open before merge", a blocker first. Leaving a finding for any other cause is a refusal.
- A review round after a fix judges each fix and reports only blockers and majors on the fixed lines.
- A real defect the base commit already has is listed with the defects the change did not cause, never fixed. In a file the change touches, it counts only when the evidence names the base commit and the check run there.
- A problem the bouncer finds itself in a file a card's change does not touch is listed as outside the change, never fixed.
