### Fixed

- A Linear feed with `assigned: 'me'` now takes only the cards assigned to EDGAR's user, plus the cards its runs still work on or wait on. Linear's own filter could answer cards assigned to someone else, and each such card a team member wrote started a run and showed up in the runs list. The feeder now checks each card's assignee itself and leaves the others out. Feeds that select by team or label are unchanged.
