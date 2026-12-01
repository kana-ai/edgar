### Fixed

- A plan whose summary, risk reason, migration note, test names or decline runs past its length limit is now cut at a word instead of being sent back to the planner, and so is an implementer's list of unfinished parts or replan reason. A title that is too long is still sent back, since the pull request uses it as it is.
