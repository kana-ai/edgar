### Changed

- The Agents page lists agents as a roster: each row shows the agent's role, what it runs on, its last seven days as one bar of completed, failed and still working sessions, its success rate, its estimated cost and its last run. Filters narrow the list by runtime, model and whether the agent worked this week. An agent's page puts its recent runs, instructions and skills in tabs beside how it is set up. Both pages fit a phone.
- Only a workspace Admin sees Agents, in the console, at `GET /v1/agents` and `GET /v1/agent`, and in `edgar agents`; anyone else is told only an Admin sees them.
