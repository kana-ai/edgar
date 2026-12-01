### Fixed

- A card that asks EDGAR to review a pull request now starts a fresh review, even when EDGAR already reviewed the pull request's newest commit or its last review failed. EDGAR adds the review label and posts one comment on the pull request saying a card asked, and that comment starts the review. Before, the label alone changed nothing on a commit already reviewed, so the card said a review was asked for and none came.
