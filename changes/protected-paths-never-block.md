### Changed

- A protected path never stops a change or asks anyone. When a card's change or a revision touches a path the project marks `protected`, EDGAR pushes it, opens or keeps its pull request ready for review, and names each such path under "Open before merge", so the person who merges approves it. Agents still cannot edit a protected path in their sessions. A project setting that asks for an approval before the branch still asks. A `pr.review` fix still never changes a protected or forge configuration file of the pull request it reviews.
