### Changed

- A cancelled run's Slack thread now says "No longer needed. Now cancelled." once, whether a person cancelled it from its page, its card was closed, or EDGAR cancelled it itself, and a card a person took keeps its one line that it was taken, as the thread already heard a failed or timed-out run. Before, the thread never heard of a cancel. An open Slack question now also closes, so its reminders stop, once its thread says it was answered by a member, taken, moved on or ended; before, only an answer given in Slack closed it. See [Slack](docs/guides/slack.md#what-it-does).
