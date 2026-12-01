### Changed

- `edgar doctor` checks chat replies through the mounted chat channel, as `edgard` picks it, instead of reading one chat service's variable. The line is now named `chat replies`, and its warning code is `error_chat_replies_off` (it was `slack replies` and `error_slack_replies_off`). A mount that renames its variables is now read correctly.
- The worker's log lines about listening in chat are named `chat replies on`, `chat replies stopped` and `chat answer refused`.
