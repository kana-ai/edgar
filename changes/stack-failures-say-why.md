### Fixed

- A dev stack screenshot that fails, and a dev stack that cannot be taken down, now say why in `edgard`'s log. The warnings `stack screenshot failed` and `stack release failed` carry the run, the error code and its full text, such as the stack helper's last line of output. Before, the pull request and the log showed only the error code, so the reason was lost.
