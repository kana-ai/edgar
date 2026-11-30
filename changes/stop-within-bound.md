### Fixed

- A worker that is stopped while it posts a notice or writes to a card now exits cleanly within its stop time. The write in flight gets 5 seconds to finish; one that has no answer by then is cancelled and goes back to the queue to be tried again, instead of holding the stop until the process is killed.
