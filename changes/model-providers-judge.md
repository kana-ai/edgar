### Changed

- A model provider now says how it judges a session's tool calls: the small model, the call and how the answer is read (`judge`). EDGAR asks the first mounted provider that has one, and denies the call when none does. The Anthropic provider declares the model and call used until now; a workspace with no such provider is refused as before.
