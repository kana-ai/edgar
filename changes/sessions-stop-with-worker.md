### Changed

- An agent session, a project check or a setup step now stops whenever the `edgard` worker that started it stops or restarts, so none outlives its worker or holds its ports. `edgard work` must run in a systemd service whose name starts with `edgar`, such as `edgar-work.service`, on systemd 249 or later; otherwise sessions are refused. See [sessions and sandbox](docs/concepts/sessions-and-sandbox.md).
