### Changed

- `pr.review` takes the pictures of the pull request it reviews, such as screenshots, and shows them in its review; after it pushes a fix to a person's branch it takes them again and shows the pushed commit's. When a person stops a CI repair after a revision's push, `card.to-pr` takes the pictures of that push before it writes the body.
