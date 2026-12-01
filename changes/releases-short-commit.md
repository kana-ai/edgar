### Fixed

- The releases page and `edgar releases` no longer fail with an internal error once a deployer records a build by its short commit id, such as `a1b2c3d`. EDGAR already accepted short ids when it waits for a fix to go live, but the releases answer still required a full 40-character commit.
