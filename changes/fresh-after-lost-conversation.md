### Fixed

- A card no longer fails for good when a restart cut an agent session off and Claude Code then answers its resume with "No conversation found". EDGAR closes that session and opens a new one with the step's task, as it already does for a session stopped before the model said anything. See [sessions and sandbox](docs/concepts/sessions-and-sandbox.md).
