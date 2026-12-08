### Changed

- A change to a project's configuration while a run is going no longer ends the run when the new rule does not touch it. A protected path the run's change does not touch, an approval at a gate the run already passed, and new checks or settings leave the run going on what its plan froze. The run still stops when the project now protects a path its change touches, or asks for an approval before the verifier has read the change.
