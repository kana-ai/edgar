### Changed

- The session guard reads a subshell `( )`, a group `{ ...; }`, a process substitution `<( )` or `>( )` and an arithmetic expansion `$(( ))`, and judges each command inside them. Before, it refused the whole line, so an agent could not run a common line such as `(cd pkg && go test ./...)`.
