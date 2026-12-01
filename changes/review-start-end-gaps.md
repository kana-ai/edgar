### Fixed

- EDGAR no longer reviews its own fix commit a second time on a pull request that a label and a mention, or a card, handed over. A new `@<account> review` comment written after its push still asks for a new review.
- A merged or closed pull request now ends the review that still waits on it, even when GitHub cleared its review request or someone removed its label.
- A handed-over pull request from a fork now hears why it is not reviewed. Before, it was skipped in silence. Its code is still never checked out.
- An outside author's pull request, such as one from Dependabot or Renovate, now gets the comment "I did not review this: its author is not on the team", with how to add the author to the team. Before, the run said the card was answered without pushing.
- The fix of `error_pull_unreviewable` now says what starts a new review: a new push, or a new comment that asks for one. Editing the title or description does not.
- A comment on a card or pull request no longer answers a run that waits for its budget question. Only the budget answer settles it.
