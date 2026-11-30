### Fixed

- A deploy wait now sees a fix go live when the release provider records the running build by a short commit id, as `git rev-parse --short` writes it. The GitHub forge accepts an id of 7 to 40 lowercase hex characters for the build it checks, and the `deploy.live` answer carries that id as recorded. Before, both took only a full sha, so such a wait could only end as overdue. A short id that names more than one commit fails with `error_github_not_found`, so a run never reads it as "not live yet". The merged fix a wait watches is still a full sha.
