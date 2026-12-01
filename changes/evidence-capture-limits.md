### Changed

- The evidence step may run for 25 minutes instead of the short limit of an outside call, so a dev stack's health check and its screenshots finish, and each call to the stack helper stops when the step stops.
- A screenshot that fails no longer drops the others: the pull request shows every image that was taken and names the one that was not, with its error code.
