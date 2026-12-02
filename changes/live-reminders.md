### Fixed

- A Slack reminder goes out only while a run still waits on that question. Questions answered on a forge or by someone who is not a member, closed at their limit, or whose run ended no longer remind, and the ones already left open are forgotten at the first check after the update. A question asked again in the same thread reminds once.
- A reply typed in a Slack thread with several open questions answers the newest one, not the oldest.
- A question whose answer the run could not use stays open in Slack. It was forgotten, so nobody was reminded and a typed reply was no longer heard as an answer.
