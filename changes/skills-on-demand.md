### Added

- An `[agents] skills_on_demand` setting in `edgar.toml`. Set it to `true` and a session's prompt lists each skill with its purpose and its section headings, and tells the agent to read a skill, or only the sections it needs, when its instructions name it or the task needs it, instead of reading every listed skill first. It is `false` by default, so the prompt stays as it was until a workspace turns it on.
- An `[agents] tool_output_cap` setting, from 1000 to 150000 characters. A Claude Code session then keeps at most that much of a shell command's output in its context. It is unset by default, which leaves Claude Code's own limit.
