### Fixed

- Settings › Members fits a phone. Names and emails stay readable, the Last active and Added by columns hide on a narrow screen, and the search and Invite button wrap instead of running off the edge.
- Settings › Members no longer says roles come from `edgar.toml` and apply after a restart. Roles live in the database and a change applies at once.
- Tests now prove that only admins can read the audit log, set budgets, change settings, invite people, revoke invitations, and change or remove members.
