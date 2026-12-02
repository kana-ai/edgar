### Fixed

- A comment that both wakes a card and mentions Edgar starts one run, not two. Before, the card's run started from the card, and the same comment also started an answer run, so a request such as "review this pull request" was handled twice and the answer could land on the card instead of where the work happens. Now, when a poll starts a run for a card and the card's item carries the comment into that run, the comment starts no answer run. A mention the run does not carry, or one read in a different poll page from its card, still starts an answer run.
