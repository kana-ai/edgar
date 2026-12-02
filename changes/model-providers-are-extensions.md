### Changed

- Model providers are their own extensions: `anthropic` and `openai`. Each says where its calls go, which variables its clients and credentials use, and how its answers report usage. The runtimes name the providers they call, so mounting `claude-code`, `claude-sdk` or `codex` brings its provider along, and no configuration changes. EDGAR's model proxy serves the providers of the mounted runtimes and knows none of its own.
- A session is given the base URL and API key variables of the mounted runtimes' providers only. A workspace that mounts only Claude runtimes no longer sets `OPENAI_BASE_URL` and `OPENAI_API_KEY` in its sessions, and one that mounts only `codex` no longer sets the Anthropic ones.
- The reviewer that judges risky tool calls calls the Anthropic provider. A workspace that mounts no Claude runtime has no reviewer: a call it would judge is treated with caution, so it is refused, or a person is asked in an interactive session.
