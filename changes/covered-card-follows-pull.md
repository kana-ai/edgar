### Changed

- A run whose change another open run or an open pull request already makes no longer ends. It follows that change: its card hears once which change it follows, stays in review while that pull request is open, and moves to testing when it merges. If that pull request closes without merging, or the other run ends with no pull request, Edgar makes the change itself and moves the card back to working. A run covered by a pull request that already merged now moves its card to testing instead of leaving it where it was.
