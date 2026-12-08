### Added

- A project can set `allow_installs = true` under `[project]` to let its agent sessions run package installs, such as `yarn add` or `pip install`, which the session guard refuses by default. The prompts follow the same key, so a session is no longer told installs are refused when they are not. Every other deny rule stays. An older EDGAR refuses a project file that has this key, so remove it before rolling back.
