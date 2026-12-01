### Fixed

- Integrations names a row by its extension and, when they differ, its mount id, such as `github · github-reviews`, so two mounts of one extension can be told apart. A secret store now shows what it provides and sits under a new Other group, not under Channels.
- The project menus on Home, Runs and Releases offer only the workspace's live projects. A project no longer in the workspace, such as the built-in demo project, keeps its runs readable but is no longer offered, and Releases no longer opens on it.
