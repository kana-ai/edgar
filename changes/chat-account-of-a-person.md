### Fixed

- A chat notice now finds the person it names the same way everywhere: the announcement of a pull request on someone's behalf, a question asked of people, asking again and reminders. It mentions the chat account linked by the member who signed in with that person's own address, else the account their address finds, and shows their name otherwise, without the domain when the name is an address. Before, a linked account was never used for a mention, so a person whose chat address differs from their sign-in address was always shown by name. A reminder looks up the linked account when it is posted, so a later link or unlink counts.

### Added

- `edgar members chat --email <email> --chat-email <email>` lets an admin link a member's chat account by the address their chat service knows them by. `POST /v1/members/chat`. A person still links their own account only by the address they signed in with.
- Each chat link is recorded in the audit log as `member.chat_linked`, with the chat account's user id, the chat email and the handle.

### Changed

- Do not roll back below this version while Slack questions are open: an older version cannot read the open questions this version keeps, drops them, and stops their reminders. Roll forward instead.
