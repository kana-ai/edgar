### Fixed

- A Claude session can change the Markdown notes under a project's `.claude` folders, such as its skills. Claude Code asks a person before such an edit and a session has nobody to ask, so a run that had to update a skill failed or asked for access. Settings, hooks and every other file Claude Code protects there stay refused, the same way in the `claude-code` and `claude-sdk` runtimes. See [the guard](docs/concepts/sessions-and-sandbox.md#the-guard).
