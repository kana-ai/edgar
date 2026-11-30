### Changed

- An agent session, a project check or a setup step now stops whenever the `edgard` worker that started it stops or restarts, so none outlives its worker or holds its ports. `edgard work` must run as a service of the system manager named `edgar*.service`, such as `edgar-work.service`, in `system.slice` or an `edgar*` slice, on systemd 249 or later (254 or later recommended); otherwise sessions are refused with `error_sandbox_unenforceable`. See [sessions and sandbox](docs/concepts/sessions-and-sandbox.md).
