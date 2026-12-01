### Fixed

- A run that asks again in a chat thread posts one message: "_Requires a human again_ (@person): ..." with the new question's buttons. Before, each repeat posted that line and then the whole question again, its card headline and buttons included. It shows that question's own sentence, where the repeated card showed the first question's. The first question of a run still posts in full. A chat extension reads the person asked again from the ask's new optional `again`. Email gets one mail per repeat instead of two. See [Slack](docs/guides/slack.md#what-a-runs-thread-hears).
