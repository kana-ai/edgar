### Fixed

- A change that changed no file no longer runs the checks, the review, the second review and a fix round, each of which spends model time on nothing, before it stops on a question. The plan goes back to the planner once with the implementer's notes, so it can plan another way, and a second empty change ends the run declined with the implementer's reason on the card.
