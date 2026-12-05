### Fixed

- After a revision pushes to a pull request, the run that opened it judges exactly the pushed commit. Before, a branch read that came back before the push reached it could take the run back to the commit before: its checkout, its CI and the verifier's second look then judged that older commit, and a check could count as passed from it. Now the run keeps the commit the push recorded, unless the branch holds a later push on top of it, and the checkout is reset to exactly that commit, and read back, before the verifier starts.
- On a new commit, CI waits up to 10 minutes, never past `ci_wait_minutes`, for each check the commit before reported, such as a security scanner that starts late. Then it decides with what reported, and the pull request body and the verifier name each check that never reported.
- A revision's reply says the pull request stays a draft until CI passes on the pushed commit and Edgar decides again on it, or, when Edgar had left it ready, that it is decided again once CI passes. The reviser is told never to describe how Edgar commits or pushes its edits.
- A revision's run page, the runs list and the API show the pull request the revision works on and pushes to.

### Added

- The verifier's second look reads what CI reported on the exact commit it judges: each check's own report and annotations, and the end of each test job's log, read once per commit, cut to a size and fenced as data. It also gets the commands Edgar's own checks ran, with their results. A passing check whose report or log shows the touched tests ran counts as tested; when that evidence is missing, the verifier may still hold, but names exactly what a person checks.
- Forges can serve what CI reported on a commit through the new optional `evidence` member. The GitHub forge reads it from check runs and their annotations, and reads the end of a GitHub Actions test job's log at the address GitHub gives, on `*.blob.core.windows.net` or `*.actions.githubusercontent.com`, with no token.
