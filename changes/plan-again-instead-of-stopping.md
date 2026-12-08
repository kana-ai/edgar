### Changed

- A fixer that cannot fix a review finding no longer ends the run. Its edits stay, and the plan goes back to the planner with every finding the review upheld, the fixer's reason and the files the work changes. The new plan must cover every finding, and the implementer builds on the work already in the checkout, so nothing done so far is thrown away. A run no longer ends with `error_fix_refused`, and that code is gone.
- A fix that changes a file outside the plan is no longer a reason to stop. EDGAR adds the file to the plan, so later review rounds, the verifier and the pull request see it. A protected path never waits: the pull request names it under "Open before merge".
- The review loop keeps going past `review_passes` while the upheld findings shrink every round.
- When the review loop gets stuck, by a fix that grows the change past `review_growth_ratio` or `review_extra_files`, a fix that brings the code back to an earlier version, the same findings again, or `review_passes` rounds whose findings stopped shrinking, the plan goes back to the planner with what the loop learned. The "one more round, then declined" end is gone.
- When the implementer's refusals run out, the plan goes back to the planner with the last refusal and the end of each failed check's output before the run ends.
- A run plans again at most twice, for every reason together: a plan the implementer found wrong, an empty change, spent refusals and a stuck review loop. Only after that does it end declined with `error_flow_declined`, and the card says what is still open. A plan still found wrong after that ends with `error_plan_rejected`.
- A run that waited at the old review or implementer question before this version goes on by these rules. An earlier stop answer still stops it.
- Do not roll back below this version while a run that planned again is unfinished: an older version cannot read the replan count it stores and would fail the run.
