### Changed

- EDGAR's own faults become tracker tickets with guards, and are never posted to chat. Besides bugs, `edgar-self` now counts an agent reply that could not be read after a second ask, an agent runtime fault, and an outside call whose retries ran out; a failure a retry may still clear never counts. Faults of one code and step make one ticket, and a repeat is counted on the open ticket, which gets at most one comment a day. Windows that file at the same moment take turns, so the cap and one ticket per fault hold. A run that works on one of these tickets, or that files them, files nothing. See [EDGAR self](docs/guides/edgar-self.md).
- `edgar-self` takes `knownDecisions`, faults that are known and file nothing; `team`, `assignee` and `label`, which say where its tickets go; and `dailyCap` now defaults to 10. Past the cap, the day's other new faults go onto one collector ticket.
- A Linear card can name its team and its assignee by email. An unknown assignee answers `error_linear_assignee_unknown`.

### Added

- A crash breaker: when 4 worker processes crash within 30 minutes, EDGAR pauses new work as `the server` and sends one paused health notice. Migration 0069 adds the `incident_days` table, which counts each incident's sightings per day.
