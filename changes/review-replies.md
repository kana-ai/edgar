### Fixed

- A pull request review now reads its author's answer. The reviews mount reads the repository's comments on every poll, not only when `review_mentions = true`, and hands each comment on a pull request to the review waiting on it. Before, a reply such as `Apply F1 F3`, or a question about a finding, reached no review, and the review waited forever.
