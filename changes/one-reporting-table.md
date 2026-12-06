### Changed

- One reporting table decides where every message goes. A pull request ready for review goes to the `requests` channel and to the person who asked for the run by direct message; a review or a request done goes only to that person; a question, and a card declined because it needs a person, go to the `questions` channel once per card, with later questions in its thread; a `pr.review` question goes only to the pull request's author by direct message. A message kind the table does not list reaches nobody.
- A run that stopped or failed is told on its card only, and a cancelled run nowhere. A card closed while its question waits still says so in the question's thread.
- The list of an `email` mount gets only a feed or a credential a person must fix, after three failed polls in a row. A rate limit, an outage that heals on its own, EDGAR's own faults, worker starts and stops, pauses, money caps and the daily workspace summary send no notice; the logs, the health page and the Usage page show them. The `email` option `on` now defaults to `health`.
- A ready notice says whether its pull request is a draft.
- A notice no person should read is sent nowhere: a raw JSON headline, a question that is not one question, a decline with no reason, or an ask whose options are not named.
