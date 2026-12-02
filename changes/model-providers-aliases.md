### Changed

- A model provider now gives its own short model names (`aliases`), such as `sonnet`, and EDGAR's code holds none. The Anthropic provider declares the names used until now. `edgar doctor` reads them from the mounted providers, and its `model prices` check leaves an agent on a runtime nothing provides to the `agent runtimes` check.
