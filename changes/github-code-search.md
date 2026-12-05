### Added

- Agents can search the code of the workspace's repositories. Each `github` mount offers the read-only tool `search_code` (`<mountId>__search_code`), which searches the repositories the mount and the projects name, on their default branches, and answers at most 10 files with the projects each belongs to. It keeps to GitHub's 10 code searches a minute, answers "rate limited" with the seconds to wait instead of failing, and keeps each answer until `edgard` restarts. An agent gets it when its `AGENT.md` and its run's mode in `[modes]` name it, on Claude Code or the Claude Agent SDK.
