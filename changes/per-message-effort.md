### Fixed

- A Claude Code session keeps the effort it sets on a message. The model proxy dropped the beta flag that field needs, so Anthropic refused the session's first call with a 400 and Claude Code repeated it without the field.
