### Fixed

- A chat notice now finds the person it names the same way everywhere: the announcement of a pull request on someone's behalf, a question asked of people, asking again, and direct messages. It mentions the chat account the person linked, else the first account found for an address EDGAR knows for them (the address they signed in with, then the one the card's source gave), and shows their name otherwise, without the domain when the name is an address. Before, it looked only at the address the card's source gave, so a person whose chat address differs was shown by name even after linking.

### Added

- `edgar members chat --email <email> --chat-email <email>` lets an admin link a member's chat account by the address their chat service knows them by. `POST /v1/members/chat`.
- `edgar account notifications chat link` takes `--chat-email`, for a person whose chat address is not the one they signed in with.
- Each chat link is recorded in the audit log as `member.chat_linked`.
