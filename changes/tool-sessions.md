### Added

- An `AGENT.md` and a mode under `[modes]` may name a tool a mounted extension offers, as `<mount id>__<tool>`; a session whose agent names it, in a run whose mode lists it, has it run on the host. Claude Code and the Claude Agent SDK offer it to their agents; a session on another runtime starts without it, and the log says so. `feeder_outside` may not list one, and a worker does not start when an agent or a mode names a tool no mount offers.
