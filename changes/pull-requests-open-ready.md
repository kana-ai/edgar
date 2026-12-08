### Changed

- Every pull request EDGAR opens is now ready for review, never a draft. EDGAR no longer keeps one a draft for a held change, open review findings, failed or missing CI, or a declined part. It names each of these under "Open before merge:" in the pull request body and in the card's comment instead. A draft a person makes stays a draft, and EDGAR never turns it back. A run that left its pull request a draft before this release marks it ready at its next decision and announces it once. Commits are unchanged: one for the change, then one per review fix pass.
