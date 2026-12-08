### Fixed

- A session whose runtime runs each command in a login shell, such as `bash -lc`, now keeps its own `PATH`. The system profile a login shell reads replaced it, so every program on `EDGAR_SESSION_PATH` and in the checkout's toolchain folder was missing from those sessions. The session home now holds a `.profile` and a `.bash_profile` that set `PATH` back.
