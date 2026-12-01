### Fixed

- A stack slot leased to a run that ended without giving it back, as when its worker restarted during the run, is free again for the next run. Before, every later run of a project with one slot failed with `error_stack_pool_full` until the lease was deleted by hand.
