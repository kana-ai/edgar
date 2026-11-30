### Added

- EDGAR can review pull requests that people open. Mount GitHub with `feed = "pulls"` and a `review_label`, or `review_requests = true`, and point a feeder that runs the new `pr.review` workflow at it. A team member's pull request gets EDGAR's checks and review, and the fixes are pushed to its own branch, with a comment and a `review_done` notice when it is done. EDGAR never approves or merges it. See [workflows](docs/concepts/workflows.md#the-prreview-workflow) and [GitHub](docs/guides/github.md#review-peoples-pull-requests).
