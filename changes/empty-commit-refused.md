### Fixed

- A run no longer fails when GitHub refuses the empty commit that runs a pull request's checks again. The failing check counts as having spent its reruns and goes to the `fixer` agent, as when it keeps failing. A moved branch, or a refusal that can be tried again, is still handled as before.
