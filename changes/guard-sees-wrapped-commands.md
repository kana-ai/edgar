### Fixed

- The session guard now judges the command a wrapper runs. Before, `timeout 20 curl ...` or `env A=1 npm install` was judged by its first word, so a rule that denied `curl` or `npm install` did not apply. Wrappers whose command cannot be read, such as `env -S`, are refused.
