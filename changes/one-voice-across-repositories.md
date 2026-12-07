### Fixed

- A change across repositories now speaks on its card with one voice. Before, each repository's run commented on the shared card and moved it on its own, so a card could move to review, testing or done while another repository's pull request was missing, failed or not merged. Now only the run that planned the change writes to the card. It posts one comment once every repository has its pull request, listing each with its link and what it changes and naming any repository the card did not ask for, then moves the card to review once. A repository that failed, or whose pull request closed without a merge, gives one comment with the fix and a pointer to retry that part from its page, and the card waits on the person who asked. The card moves to testing and done only once every pull request merged. A part still posts a question only a person can answer, naming its repository, and moves nothing.
- A part that failed now tells the run that planned its change, with the failure's message and fix, instead of posting "I stopped" on the shared card. A cancelled part tells it too, with the reason given, so the change no longer waits on it.
- When the run that planned a change ends without its change merged, its ending comment lists the other repositories' pull requests and how each stands; EDGAR leaves them as they are.

### Changed

- Every pull request of a change across repositories now turns ready for review together. A repository's pull request stays a draft until every other repository's is ready too; then all of them are marked ready at once, and the card is told once. Before, each one turned ready on its own, so a reviewer could merge one repository's part of a change while another was still a draft.
