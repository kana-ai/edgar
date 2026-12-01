### Changed

- Roles are kept in the database. `[access]` in `edgar.toml` gives a person their first roles; when they next sign in, EDGAR stores them, and from then on an Admin changes them in Settings › Members, or with `edgar members role` and `edgar members remove`. A change applies at that person's next request, with no restart. Editing `[access]` later no longer changes the roles of someone whose roles are stored. It still decides for people who have not signed in yet.
- Removing a member, or leaving, now stores the role `none` and retires their model keys at once, instead of writing a grant to `edgar.toml` that applied at the next restart.

### Added

- `PATCH /v1/members` gives a member a workspace role, and `DELETE /v1/members` takes a member out. Both are for admins. An admin cannot change their own role or remove themselves, and the workspace always keeps one admin, also when two admins act at the same moment.
