### Changed

- A card that waits on a person is now assigned to that person. When a run asks a stage approval, or ends declined because a person must act, its card moves to the feeder's `waiting` state and is assigned to the member who asked for the run. When their answer lets the run go on, the card moves back to `working` and is assigned to EDGAR again. On Linear the member is found by the email they sign in with; a member with no Linear user keeps the card's assignee as it is, and the server's log says `card assignee left alone`. A person who left the workspace is never assigned.
- A run's end now moves its card. A run that ends with nothing left to do, such as no change needed, a person's decision or a change another run already makes, moves its card to `done`. A run that stops moves its card to `waiting`, assigned to the member who asked for it, or to nobody when none did. A run a person cancels leaves its card as it is. A feeder that names no state for a stage still moves nothing.

### Fixed

- A run waiting on the member EDGAR handed its card to is no longer cancelled as if a person took the card.
- An assignee write on a GitHub issue no longer posts its value as a comment; GitHub issues keep their assignees.
