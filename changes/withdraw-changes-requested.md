### Fixed

- A pull request review that asked for changes because of a blocker no longer keeps asking once EDGAR applied every blocker. After the push, EDGAR dismisses its own review with "The blockers are applied in" and the commit, so it no longer blocks the merge. It never approves. When GitHub refuses the dismissal, such as on a branch whose protection lets only some people dismiss reviews, EDGAR goes on and says nothing.
