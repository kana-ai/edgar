### Added

- `edgar doctor` warns about a project whose every check sets `paths`, with `error_project_checks_path_bound`: a change outside those paths runs no check, so nothing proves it. Add one check with no `paths`, such as the build, lint and tests a developer runs on every change.
