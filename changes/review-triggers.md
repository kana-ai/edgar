### Added

- People can hand a pull request to EDGAR's review in two more ways. `review_teams` on a `feed = "pulls"` mount offers a pull request that asks one of those teams for a review. With `review_mentions = true`, a comment whose first line is `@<account> review` asks EDGAR for a review, which is how people reach a GitHub App, since GitHub does not let a pull request ask an App for a review. The label and review requests to EDGAR's own account work as before. See [GitHub](docs/guides/github.md#review-peoples-pull-requests).
- A pull request can be reviewed again. A new push to a pull request the label or a review request still hands over, or a new mention, starts a new review once the last one has ended; a request that comes during a review waits for it. EDGAR's own fixes start no second review. See [work items and runs](docs/concepts/work-items-and-runs.md#a-card-can-run-again).

### Changed

- An open draft pull request is no longer offered for review.
- The github extension no longer exports `pullRequestState`; read a pull request through the forge instead.
