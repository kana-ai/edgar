### Changed

- `pr.review` takes the pictures of the pull request it reviews, such as screenshots, when it posts its review at once, and shows them in that review with the commit they were taken at. A review that fixes first takes them once, after its push, and shows the pushed commit's. A pull request a card run holds gets no pictures from the review, since that run takes its own. When a person stops a CI repair after a revision's push, `card.to-pr` takes the pictures of that push before it writes the body.
