### Added

- A shared feeder mount can route an item by the commit it names. When no label or name decides, EDGAR asks each project's forge whether its first repository holds the item's commit, and starts the run in the one project that does, before a `default:<name>` label and the workspace's `default_project`. No project, several projects, or a forge that cannot tell leave routing as it was. Answers are kept while the worker runs, so one build is asked about once per project.
- The `google-cloud-logging` extension has a `commitPattern` option: a regular expression with one capture group that finds the build's commit id, 7 to 40 hex digits, in an entry's text when the entry has no `commit-sha` label, such as `git: ([0-9a-f]{7,40})`. Incidents from virtual machines, whose entries name no service a project answers to, then reach the project whose repository built them.
- The `github` forge says whether a repository holds a commit, named by a full or short id.
