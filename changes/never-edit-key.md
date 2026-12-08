### Added

- A project file can list `never_edit` path globs under `[project]`, such as `certs/**`, for material agents never read or edit. An agent session refuses a read, a search or an edit of one, and any shell command that names one; the sandbox makes each one that exists read-only. Triage, the planner and the implementer are told these paths, and a plan never lists one. A change that still touches one is never pushed: the run ends with `error_never_edit_path`, which names each file, and nobody is asked. `edgar init --preset` reads and writes the key.

### Changed

- Agents may now edit a project's `protected` paths. The session guard no longer refuses an edit of one, and the sandbox no longer makes one read-only. The agent is told the path is protected, and the pull request names each one the change touches under "Open before merge", so the person who merges approves it. Move a path agents must not touch at all to `never_edit`.
- When a change edits a `never_edit` path the session guard missed, nothing is pushed, and the card names the file and the change a person makes there by hand. Nobody is asked.
