### Changed

- Memory vectors are stored at half precision (migration `0059_memory_vectors`; needs pgvector 0.7 or newer). The OpenAI embedder uses `text-embedding-3-large` with 1,024 numbers, and embeds at most the first 8,191 bytes of a text. Memory search still matches by words only, since nothing uses the embedder yet.
