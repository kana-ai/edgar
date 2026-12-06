### Added

- A pull request review whose feeder names a tracker of another kind, such as Linear, now has a card there: one card per pull request, used again by every later review of it, or the card the pull request names by key in its title, branch or description, found on the tracker and written to by its id. The card moves to working while EDGAR reviews and fixes, to waiting while it asks the author, and to review when the review is done, never to done. A card the pull request names stays its owner's: EDGAR never reassigns it, moves it only forward, leaves it alone while a run of that card is live, and a comment on it does not answer the review. How a review ends is also said on the pull request. A review already open when this version starts gets its card on the next poll. See [GitHub](docs/guides/github.md#review-peoples-pull-requests).

Limit: a run now keeps its item's branch, so a rollback to a version before this one cannot read the runs that keep one.
