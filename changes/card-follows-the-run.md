### Changed

- A card that waits on a person is now assigned to that person. When a run asks a stage approval, or ends declined because a person must act, its card moves to the feeder's `waiting` state and is assigned to the member who asked for the run. When their answer lets the run go on, the card moves back to `working` and is assigned to EDGAR again. On Linear the member is found by the email they sign in with; a member with no Linear user, or an address two users share, keeps the card's assignee as it is, and the run's own journal says why in a `delivery_skipped` line. A person who left the workspace is never assigned. The state and the assignee change in one write, so a card in a later column, such as testing, keeps both.
- A run's end now moves its card. A run that ends with nothing left to do, such as no change needed, a person's decision or a change another run already makes, moves its card to `done`. A run that stops moves its card to `waiting`, assigned to the member who asked for it, or to nobody when none did; a machine finding nobody asked for keeps its assignee. A decline moves the card by what it means: `done` when the card needs no code change, `waiting` with the member when a person must act.
- A new run of a card, such as a retry, a revision or a restart from a reply, takes the card back to EDGAR when it starts, while the member a run handed it to still has it. A card a person reassigned since stays theirs. A run a person cancels leaves its card as it is. A feeder that names no state for a stage still moves nothing.
- A run the engine ends itself, out of time or budget, crashed, or out of retries, now moves its card as a stopped run does: to `waiting`, assigned to the member who asked for it, or to nobody. It moves only a card the run left working or in review, so a card already handed to a person, or a pull request under review, stays as it is.
- A pull request a person closed without a merge now moves its card to `waiting`, assigned to the member who asked for the run, instead of leaving it in review.

### Fixed

- On a Linear mount that reads only the cards assigned to EDGAR, a card handed to a person is still read while its run lives, so an approval answered there is heard and closing the card cancels the run. A card EDGAR filed without the feed's label is read the same way.

- A run's own hand-over to the person who asked for it, and its hand-back, no longer start a new run on a later update once that run ended. Another person's take still does, whether it ended the run or came while the run worked. Each stored version now keeps the email of the person it was assigned to, when the tracker names one (migration 0071).
- A lost answer to a Linear status write that also hands the card over is written again when the assignee did not change, not only when the state did not.
- A run waiting on the member it handed its card to is no longer cancelled as if a person took the card. A hand-over an earlier run made no longer hides a real take.
- An assignee write on a GitHub issue no longer posts its value as a comment; GitHub issues keep their assignees.
