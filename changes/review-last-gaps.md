### Fixed

- A card that only asks for a review of a pull request now ends done, not declined. Its run page shows Done with a link to that pull request.
- The pull request's author can approve a review's changes from the web app or chat with Apply all or Skip, when their grant in `[access]` links their `github_id`. Everyone else is still refused.
- An answer such as `Apply all` written in a review's own text on GitHub now counts, like the same answer in a comment. EDGAR's own reviews are never read as answers.
- A review whose notes GitHub refuses on the diff no longer fails when all its notes together are too long for one review text. The text keeps the notes that fit and says the rest is on the run page.
- A review reads the newest comments of a busy pull request, not the oldest.
- The most findings a round can uphold always fit in the posted review's record.
