### Fixed

- A change the verifier held is judged again once the repository's CI passes on the pull request's head. The verifier gets its earlier verdict and each CI check with its result, and answers ship or hold again: a claim CI disproved, such as "no check ran", leaves the pull request's body, and the pull request is marked ready on ship. A risk no CI check covers may keep it a draft. This runs at most once per head commit, with the agent and timeout of the `vet` stage. See [workflows](docs/concepts/workflows.md#the-cardto-pr-workflow).
