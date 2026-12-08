### Fixed

- A pull request review whose checks fail before any fix now stores its checks as failed, not passed. The review still goes on and names the failing checks, as before; the run page now says "Checks failed" for that step, and nothing reads the stored result as proof.
