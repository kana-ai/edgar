### Fixed

- A step that hits a rate limit no longer fails after three quick tries when the limit resets minutes later, throwing away the work the run had done. The run waits until the reset the service named, at most an hour, or 5 minutes when it named none, plus up to a minute at random, and spends no attempt. The wait moves the run's deadline by its length. A step waits out at most 6 rate limits, counted apart from its outages, before it fails as exhausted. This covers an agent's turn too, when its model provider rate limits every credential it may use: the turn resumes its session after the wait.
- A retry gets the deadline window its run kept, not one stretched by rate-limit waits or by a person's answer.

A run waiting at a deploy goes on: no step, stage or stored state changed.
