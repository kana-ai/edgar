### Changed

- An agent session may run a project's `[[setup]]` step lines as they are, as it already could its `[[checks]]` lines, with no deny rule and no reviewer. A session that needs to install again after it changed a dependency runs the project's own install line instead of being refused.
