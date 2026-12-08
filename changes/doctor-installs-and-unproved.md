### Added

- `edgar doctor` warns about a project with checks but no `[[setup]]` step and no check that installs, so its checks may run without their dependencies (`error_project_installs_nothing`).
- `edgar doctor` warns about a project more than half of whose last 20 runs that reached verify had no check run, or only checks that prove nothing (`error_project_mostly_unproved`).
