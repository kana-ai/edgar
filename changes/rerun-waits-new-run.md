### Fixed

- After EDGAR runs a failing check again, it now waits for the check's new run before it judges the check. Before, it could read the old failed run again a moment later, spend every rerun in seconds, and send the check to the fixer or ask a person while the new run was passing. This applies to every CI round, and to the base branch's checks too.
