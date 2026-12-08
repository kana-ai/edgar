### Changed

- The comments EDGAR leaves on a card are short again, as in the first version. The comment for an opened pull request starts "Opened <pull request>.", then says what EDGAR's checks ran and what CI said, without the closing "It needs a review and a merge." A change another pull request already makes reads "Duplicate of …". A merged change that no build runs yet no longer ends with "Please check the deploy."
- The pull request body gives the merge risk as a level and its reason under "Merge risk". It shows one level, the one judged on the finished change. The implementer's notes appear without a heading of their own.
- A run that fails through EDGAR's own fault no longer mentions a step, and says the failure is recorded with EDGAR's own errors.
