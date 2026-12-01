### Fixed

- An extension that asks for a document with a prompt over 100,000 characters is now told so at once, and no run starts. Before, the run started and then failed with "The stored input of step heard does not match its schema", which did not say what was wrong. Extensions can read the limit as `writePromptLimit` from `@edgar/core`.
