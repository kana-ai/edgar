### Added

- Settings has a Model access page for Admins. It lists the workspace's model keys, the ones every run can fall back on: `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKENS`, `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`. Each row says whether `.env` sets the key, and Test checks a set key with one tiny model call and shows what it found: Works, Limited until, or Refused. The page never shows a key's value or any part of it; change a key in `.env`, then restart edgard.
- `edgar workspace keys`, or `GET /v1/workspace/keys`, lists the same, and `edgar workspace keys test <keyId>`, or `POST /v1/workspace/keys/<keyId>/checks`, tests one key, named by its variable. Both are for Admins. The last test of each key is kept until edgard restarts.
