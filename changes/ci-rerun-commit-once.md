### Fixed

- When GitHub refuses to rerun a check, EDGAR pushes one empty commit to run the checks again. If the worker stopped after that push but before it recorded the answer, the retry used to find the branch moved and end the run. The commit now carries an `Edgar-Call` trailer, so the retry finds it and goes on without a second commit. See [GitHub](docs/guides/github.md).
