### Changed

- The planner can no longer end a scanner finding's run as done by declining it with nothing to show. A decline is taken only with a close whose proof held, or with a commit on the default branch that already fixed the finding, and never when the scanner says a fixed version exists. Any other decline goes back to the planner once, and a second ends the run declined with what blocked the fix written on the card, instead of done. See [Workflows](docs/concepts/workflows.md).
