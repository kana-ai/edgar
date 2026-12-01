### Fixed

- A pull request review no longer turns a check failure that has nothing to do with the pull request into a finding. When a check that fails on the pull request also fails on the base commit, the review says so next to the check's name: "fails on the base branch too" when it fails the same way there, or "fails without this change too: the check environment" when it fails another way. The reviewer reads the same words and is told not to raise findings from such checks. A check that fails only on the pull request is listed as before.
