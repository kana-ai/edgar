### Changed

- EDGAR no longer asks a person what to do when the implementer's refusals run out, when no check ran, when the review loop stops short of clean, or when the verifier holds a change. A person merges every pull request anyway, so their review is the gate. The questions after a CI failure and after a failed catch-up with the base branch still ask, for now.
- When the verifier holds a change, the pull request opens as a draft and stays one. Near the top of its body it says "I chose to open this as a draft because" the verifier's reason, then what to check, and the card says the same in one line. The run waits for the merge as any other, so comments still revise it.
- When no check ran on a change, neither the project's nor a CI's, the change goes on to review and its pull request stays a draft that says no check ran, in place of a question before review.
- A review loop that stops short of clean gets one more round by itself. When it still stops short after that round, the run ends declined with `error_flow_declined`, and the card says what stopped it and the first finding left.
- When the implementer's refusals run out, the same refusal twice or `max_attempts` of them, the run ends declined with `error_flow_declined`, and the card gets the refusal and the end of each failed check's output.
- No question offers "Ship as it is" any more. The question before the pull request for a protected path or an approval offers "Open the pull request" or "Stop".
- A run waiting at one of those questions when this version is deployed does not keep waiting: the deploy closes the question, and the run goes on by these rules. An answer a person already gave is still used. A run waiting for a protected path or an approval keeps waiting for its person.
- Do not roll back below this version while a run whose question the deploy closed is still pending: an older version cannot read the empty answer and would fail the run.
