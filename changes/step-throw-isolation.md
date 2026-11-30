### Fixed

- A step whose own code throws, instead of returning a failure, now fails only its own run, with the code `error_step_threw` and the first part of what it threw. Before, the throw stopped the whole worker process: every run that worker held was handed back, charged a crash, and parked after two such crashes, even when only one of them was at fault. A remote step that throws after it may have sent its call is looked up first, as an unanswered call is. A database failure inside a local step still rolls the step back and retries as before.
