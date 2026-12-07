### Fixed

- A card that is no longer EDGAR's now also ends the part runs of its change across repositories, a part waiting for its merge included, even after the run that planned the change ended. Before, only the runs the card itself started were ended, so a part in another repository kept waiting after a person took the card. The hand-over a part honours is the one the run that planned its change made. Ending a part never closes its pull request.
