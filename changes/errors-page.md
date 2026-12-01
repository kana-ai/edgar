### Added

- The console has an Errors page, under Work for an Admin. It lists each kind of error the log feeders brought in, newest sighting first: how many times it was seen and in how many incidents, when first and last, and what EDGAR did about its newest incident, with a link to its run. It can be kept to one log feeder or project, and pages like Runs. The API is `GET /v1/errors`.
- Each sighting of a log incident now keeps when it was first seen and how many times. Migration `0055_feed_item_sighting_backfill` fills these in for log incidents stored before, from each incident's id, version and text, so Errors counts them too.
