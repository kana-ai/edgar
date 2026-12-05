### Fixed

- The bouncer is asked again less often. Its prompt lists every reviewer finding's id as a checklist its verdict must cover, so a verdict that leaves one out is rarer. A verdict written the way the bouncer's own instructions word it is now read instead of sent back: a merge risk of `moderate` reads as `medium`, an upheld finding's reproduction given as its `reason` is kept as its evidence, and a `significant_paths` list is read and left unused. Each time a verdict was sent back, the bouncer judged every finding again.
