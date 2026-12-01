### Changed

- A cancelled run tells the person who started it why: the reason a step declined it, who cancelled it and what they said, or that its card was closed upstream, instead of only "It was cancelled." A failed run tells them the cause its card hears.
- A run a person cancels from its page or the command line now comments on its card once, naming them and quoting their reason, so the card says what happened to the work.

### Fixed

- A person who cancels a run that is already running is no longer emailed about their own cancel.
