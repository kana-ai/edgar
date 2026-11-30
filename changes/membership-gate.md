### Added

- Extensions can decide who may become a member through a `membership` capability. edgard asks it once, at an identity's first sign-in, with intent `join` or `accept_invitation`; a refusal writes no member, and an active member is never asked again. With several such mounts, each must admit. A gate that cannot decide refuses. It never gives a role. No built-in extension provides one yet. See [extensions](docs/concepts/extensions.md#membership).
