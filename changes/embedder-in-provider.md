### Changed

- The OpenAI extension owns the text embedder that memory search can use, and a model provider may say how it embeds text. The `error_embedding_*` codes move from `@edgar/agents` to the OpenAI extension, with the same names.
