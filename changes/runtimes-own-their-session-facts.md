### Changed

- A runtime now declares the fixed variables its sessions get (`environment`) and the repository guidance files its program reads itself (`capabilities.guidance`). Codex declares `CODEX_HOME` and `AGENTS.md`, so only Codex sessions get `CODEX_HOME`. EDGAR's own session variables always win.
- The fix of `error_credential_refused` no longer names two vendors' commands.
