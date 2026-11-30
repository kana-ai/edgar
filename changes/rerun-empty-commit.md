### Changed

- A GitHub App without write on Actions or Checks can now have a failed check run again. EDGAR reads the installation's grants from its token. When it may not rerun a check, it no longer asks GitHub and gets refused: it pushes one empty commit, "Run the checks again", on the run's own branch, which runs the pull request's checks again within the same rerun limit. A squash merge drops it. See [GitHub](docs/guides/github.md).
