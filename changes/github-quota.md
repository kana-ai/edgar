### Added

- When a GitHub installation's rate limit runs low, EDGAR logs `github quota low`, naming the mount and the operations that used the quota most, so the next rate limit can be traced to what caused it. It logs once each time half, a fifth, a twentieth and none of the hour's limit is left.

A run waiting at a deploy goes on: no step, stage or stored state changed.
