### Added

- Memory search also matches by meaning when the OpenAI API key is set: a background step embeds accepted memories once a minute, and each search embeds its text once. Without a key, or while the provider is slow or down, search matches by words only, as before. The text of accepted memories and of searches is then sent to OpenAI.
