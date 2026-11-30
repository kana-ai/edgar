### Fixed

- Deleting a run that another run retries is now refused with `error_run_delete_has_retries`, which names the retries. Before, the delete went through and the retries it kept lost their link to the run they retry, so they dropped out of their card's runs: the card could start a duplicate run, and a retry no longer showed the pull request of the run it retried. A whole retry chain can still be deleted, from its newest retry back. See [error codes](docs/reference/errors.md#edgard-appsedgard).
