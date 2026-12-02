### Added

- An evidence provider can run programs of its own, with `request.sandbox.run`: on a clean copy of the base commit or of the base with the whole change, in a session unit, with the package registries or no network, and gets back the files they left. See [Programs in the sandbox](docs/concepts/extensions.md#programs-in-the-sandbox).

### Fixed

- EDGAR can read what a session or a check leaves in its private home folder on every host. The launcher now grants the slot to the service user that called it too. Install `packages/runtime/host/edgar-session-run` again to have it, as [Self-hosting](docs/operating/self-hosting.md#4-agent-sessions) says.
