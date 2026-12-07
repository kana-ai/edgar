### Added

- `edgar doctor` has a `chat accounts` check: it lists, as warnings, each active member with no linked chat account whom the chat service cannot find by the address they sign in with, with the command that links them, and says when it could not check. The chat extension also logs a warning each time a notice shows a person's name instead of a mention. Before, such a notice quietly named the person without tagging them. See [`edgar doctor`](docs/reference/cli.md#edgar-doctor).
- An admin can link a member's chat account without the confirming direct message, with `edgar members chat --quiet true`. The account must still be found by its chat email, and the audit entry says the link was quiet. See [`edgar members chat`](docs/reference/cli.md#edgar-members-chat).
