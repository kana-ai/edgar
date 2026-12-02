### Added

- Tools an extension gives agents get a place to run: on the host, where their credentials stay, with each call judged by the session's guard, limited in number, time and size, and its answer redacted and fenced. No session is offered one yet.

### Changed

- A tool an extension declares states `reads: true`, and its `run` takes a third argument, `call`, with the signal that aborts when the call is cancelled or out of time. An extension that declares a tool adds both.

### Fixed

- The guard reads a tool call whose characters arrive in two parts as they were sent.
