### Fixed

- A worker that stops on a bug in one run no longer counts the crash against every other run it was working on. It first marks that run `run_crashed` in its journal, and the reaper charges the crash to that run alone. The other runs go back to the queue without spending their crash budget, so a healthy run is no longer parked because a neighbour kept crashing. A worker that was killed marks nothing, and every run it held counts the crash as before.
