### Fixed

- A run past its deadline now stops before its next local or remote step, with `error_run_deadline_passed`, and its card hears that it ran out of time. Before, only agent steps checked the deadline, so a late run could still push, comment or open a pull request. A wait keeps its own limit, and a call already in flight is still looked up before the run ends.
