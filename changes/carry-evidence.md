### Changed

- The review loop of `card.to-pr` passes on what each agent learned, so the next one does not work it out again. The reviewer now gives the lines and the reason of each finding, as the review of a person's pull request already did. The bouncer may say how it reproduced each finding it upholds, and the fixer sees that with each finding's reason. What the fixer says it changed is kept with its round, and the reviewer, the bouncer and the fixer of every later round see what changed in the rounds before.
- The bouncer may uphold a finding by its id alone, as before, or by its id with how it reproduced it.
- Only the bouncer's word counts as reproduced: evidence a reviewer adds to a finding is dropped. The fixer gets every upheld finding and every earlier round whole, never cut short.

A run waiting at a deploy goes on: no step, stage or jump changed, and a state stored before this release reads as one with no evidence and no recorded changes. A state stored after it, with evidence or recorded changes, cannot be read by an earlier release, so rolling back to one fails such a run with a state that does not parse.
