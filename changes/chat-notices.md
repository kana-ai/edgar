### Changed

- Personal notices no longer name one chat service. The chat extension sends a person's direct messages under the channel `chat`, and names its service, so Settings › Notifications still shows Slack and its switches as before. The command line is now `edgar account notifications chat link` and `chat unlink`, `--channel chat|email`, and the routes are `/v1/account/notifications/chat`. The notifications answer has `chat` and `chatService` in place of `slack`.
- The refusal for an address no chat account uses is now `error_chat_user_not_found`, and it names the chat service.
- Existing links, choices and queued notices move to `chat` when the database migrates; nothing has to be linked again.
