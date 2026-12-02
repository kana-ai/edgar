### Changed

- A finding EDGAR declined or failed is checked again on its own. A finding a scanner or a log source wrote runs once more when its facts change, as cards already did, and also when its newest run ended more than 30 days ago with the same facts; the same facts are rechecked once, never twice. A batched finding whose batch ended now starts a new batch when it comes back with new facts, instead of being linked to the finished one. A declined log incident starts again only through the 30-day recheck, never because a sighting's count or numbers changed.
