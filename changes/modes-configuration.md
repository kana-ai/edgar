### Added

- `[modes]` in `edgar.toml` sets the tools each of the six run modes allows. A mode it names takes the listed tools; another name stops the worker at start with `error_mode_unknown`. Without it, the built-in modes keep their tools. `feeder_outside`, the mode of a card from someone outside the team, may only list `fs.read`, `fs.search` and `memory.recall`; anything more stops the worker with `error_mode_outside_write`, and a tool name that does not exist with `error_mode_tool_unknown`. A project's `[approvals]` still only adds gates: no setting removes the four a person always holds. `edgar init --preset` takes `[modes]` too. See [configuration](docs/reference/configuration.md#modes).

### Changed

- Every session now gets only the tools its agent names that its run's mode allows. Before, only a run from an outside author was limited. `feeder_team` now also allows `shell.readonly` and `shell.scratch`, which a team run's reviewer, verifier, analyst and bouncer use, so the shipped agents keep every tool they had. A workspace `AGENT.md` that names a tool its run's mode lacks now loses that tool in that run, such as `memory.capture` in a `feeder_team` run.
