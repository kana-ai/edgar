### Fixed

- Vanta resources past the first 500 vulnerabilities are placed too. A failing resource the lists did not reach is read by id, its vulnerability then its asset, at most 50 reads a poll, so it lands in its project's item instead of an item routed by its name. A read that fails for now makes the poll try again.
