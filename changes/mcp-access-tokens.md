### Added

- You can connect your own Claude Code, or any MCP client, to EDGAR's tools on `/mcp` with a personal access token. Make one in Settings, Connections, give it a name, and pick Read, which caps your roles at Viewer, or Write, which acts with your real roles and needs Operator or Admin somewhere. EDGAR shows the token once, with the ready `claude mcp add` command, and keeps only its SHA-256. Tokens are taken only on `/mcp`, never on `/v1`, and you can revoke one at any time. See [Claude Code over MCP](docs/guides/mcp.md).
