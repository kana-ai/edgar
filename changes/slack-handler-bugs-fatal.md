### Changed

- A bug while handling a Slack event, such as an answer or an ask that throws, now stops the worker with an `uncaught failure` line so its supervisor restarts it. Before, the worker logged one line with no detail and went on, so the bug stayed hidden.
