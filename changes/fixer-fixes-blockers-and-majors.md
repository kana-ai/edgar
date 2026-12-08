### Changed

- The review loop's growth budget covers minor findings only. The fixer fixes every blocker and major, also beyond the plan's files. A blocker or major it leaves for the budget goes back to it once to fix, and a second time sends the plan back to the planner. One it leaves because it needs a different design sends the plan back at once. Before this, such a finding could be left, and the loop could end clean with it open.
- A fixer reply whose list of findings left holds an entry that cannot be read keeps the rest, instead of stopping the run.
