### Added

- An `AGENT.md` and a mode under `[modes]` may name a tool a mounted extension offers, as `<mount id>__<tool>`; a session whose agent names it, in a run whose mode lists it, has it run on the host. `feeder_outside` may not list one, and a worker does not start when an agent or a mode names a tool no mount offers. No agent runtime offers these tools to its agents yet.
