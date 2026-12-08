### Changed

- A check whose program the host lacks (exit 127 or 126, or "command not found") no longer ends the run after its work is done. It counts as not proving the change: the run goes on and keeps its work, and its pull request is a draft unless the forge's CI proves the change. A real failure in another check still sends the change back to be fixed. A pull request review is posted instead of stopping.
