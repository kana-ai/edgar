### Added

- An audit log keeps who did what to what, and when: one entry per change, written in the same transaction as the change, so it is kept exactly when the change is. Pausing and resuming new work are its first entries. Admins read it a page at a time, newest first, at `GET /v1/audit`.
