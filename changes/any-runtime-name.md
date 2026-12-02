### Changed

- An agent may name any runtime a mounted extension provides, not one of four fixed names, and the database stores any runtime name (migration `0058_session_runtimes`). `edgar doctor` gains `agent runtimes`, which warns with `error_agent_runtime_missing` of an agent on a runtime nothing provides. A misspelled runtime is now this warning, and the session is refused with `error_session_runtime_missing`; before, the agent file was refused.
