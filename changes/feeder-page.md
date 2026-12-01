### Added

- Each extension that feeds work has its own page in Integrations, opened from its panel with Open feeder. It shows what the feeder brought in over the last 7 days, and how much of it started a run, needed nothing or is still waiting. It lists each item, newest first, with what came of it and a link to its run. A switch pauses and resumes the feeder for one project at a time. Only an Admin may open it. The API is `GET /v1/feeders/<mount>` and `GET /v1/feeders/<mount>/items`.
- A pause can carry a reason: `edgar feeds pause <project> <mount> --reason <text>`. EDGAR keeps who paused a feeder, when and why. The feeder's page shows them, and the audit log records each pause and resume. A feeder that EDGAR pauses itself, because its last cards changed nothing, says so.
