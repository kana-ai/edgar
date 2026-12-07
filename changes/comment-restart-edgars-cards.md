### Fixed

- A team member's reply on a card EDGAR filed picks the card back up only while the card is still EDGAR's: assigned to EDGAR, or held by the person, or nobody, that a run of the card handed it to. Before, a reply from a person who had taken the card started a run on it anyway. A reply on a card a person took now starts nothing; assign the card back to EDGAR and reply again. The Linear feeder reads who has the card with each comment. See [workflows](docs/concepts/workflows.md).
