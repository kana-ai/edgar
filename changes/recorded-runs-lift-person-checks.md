### Changed

- A check held for a person can now be lifted by evidence EDGAR already has. The verifier sees each held check beside the runs recorded on the same tree, EDGAR's own checks that passed and what the bouncer ran, and lifts a check only by citing one of those runs; a lift that cites anything else is ignored and the check stays held. Once a later push changes the tree, nothing is lifted.
- The implementer is told it can install a tool or package a check needs from the package registries, such as npm and PyPI, through the proxy its package managers already use.
- The reviewer and the bouncer are told the same: the session can install and run any package or tool from the registries, so a proof that needs only those is never a check for a person.
