### Added

- Admins can read the audit log in Settings › Audit log, the last page of the Workspace section. Each change shows when it was made, who made it, the change in a plain sentence with its key and values, and its kind, and opens to show the value before and after. Filters keep the changes of one person, one kind (setting, member, invitation or workspace key) and the last day, 7, 30 or 90 days; the page opens on the last 30 days, ten changes at a time.
- A change to `edgar.toml` saved through Settings or `POST /v1/settings/changes` keeps one `setting.changed` entry per setting it changed, with its key and its value before and after. Long values are cut to 200 characters.
- Testing a workspace model key keeps a `key.tested` entry with the variable's name and whether the key works, is limited or was refused. The key's value is never kept.
- `GET /v1/audit` takes `person` (a member's email), `kind` (`setting`, `member`, `invitation` or `key`), `since` (a time) and `offset`, and its `count` covers only the entries the filters keep. Each entry now carries its `kind`, or null for a kind the log does not know.
