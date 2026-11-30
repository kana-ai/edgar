### Added

- Admins can see trouble without reading the logs. `edgar health`, or `GET /v1/health`, shows each feeder's last failure with its code and time, the notices that died and the card write-backs that failed in the last 24 hours, the runs whose worker's lease expired, the parked runs, whether claims are held, and the free disk of the runs folder. Only an Admin may read it. The public `/health` is unchanged. A feeder failure recorded before this change shows no time. See [self-hosting](docs/operating/self-hosting.md#6-the-identity-aware-proxy).
