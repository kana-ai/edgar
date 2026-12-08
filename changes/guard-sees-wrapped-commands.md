### Fixed

- The session guard now judges the command a line really runs. Before, a rule that denied `curl` or `npm install` did not apply to `timeout 20 curl ...`, `env A=1 npm install`, `sh -c 'curl ...'`, `xargs curl`, `find . -exec curl ... ;` or `/usr/bin/curl`, because only the first word was matched. Wrappers are read with their options, shell strings and `eval` are read as shell lines, and an ask or deny rule matches a command by its path. A line whose real command cannot be read, such as `env -S`, is refused.
