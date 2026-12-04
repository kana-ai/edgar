### Added

- A `bounce_without_findings` knob under `[workflows."card.to-pr"]`. Set it to `false` and a review round that raised no findings goes straight on without the bouncer, which otherwise reads the whole change again to judge nothing. It is `true` by default, so nothing changes until a project turns it off.

A run waiting at a deploy goes on: a stored run reads the knob as `true`.
