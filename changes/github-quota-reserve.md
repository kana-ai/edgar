### Changed

- Every GitHub mount of one App installation now shares one rate limit, and a tenth of the hour's limit is kept for runs' steps. Once GitHub's answers show no more than a tenth left, feed polls and checks of waiting runs fail at once with `error_github_rate_limited` until the limit resets, without calling GitHub, while pushes, comments and the other calls a step makes go on. Once nothing is left, nothing calls GitHub until the reset. Before, polls and watches could spend the whole hour, and then steps failed too. See [GitHub limits](docs/guides/github.md#limits).
