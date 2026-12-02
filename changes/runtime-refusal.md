### Changed

- A model that refuses a task under its provider's usage policy is now its own failure, `error_runtime_refused`, instead of an unclassified one. EDGAR plays the turn once more on the agent's fallback model, as it does for an overloaded model. When the fallback refuses too, the run ends with that code and the reason, never as declined. Claude Code, the Claude Agent SDK and Codex each recognise their provider's refusal text.
