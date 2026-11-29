# Claude Code

Gives EDGAR a runtime: agent sessions with the Claude Code command line. An agent uses it when its `AGENT.md` says `runtime: claude-code`.

## What it gives

- **Runtime:** one `claude` process per turn, resumed by session id, inside the session's sandboxed unit.
- Every tool call goes through EDGAR's guard, through a `PreToolUse` hook that runs `edgar guard`. A hook that fails or times out blocks the call.
- Only the session's own tools exist, none is pre-allowed, and user settings and MCP servers are off.
- The agent's `effort`, when its `AGENT.md` sets one, is passed as `--effort`.
- Claude Code keeps its own system prompt. EDGAR appends the agent's prompt with `--append-system-prompt`, and loads no settings or hooks from the checkout (`--setting-sources ''`). The checkout's `CLAUDE.md` and `AGENTS.md` come in the first message, fenced. See [Sessions and sandbox](../../docs/concepts/sessions-and-sandbox.md#what-a-session-sees).

## Options

None. Pass nothing, or `{}`.

## Variables

| Variable                   | Secret | Required         | What it is                                                           |
| -------------------------- | ------ | ---------------- | -------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN`  | yes    | one of the three | A Claude subscription token.                                         |
| `CLAUDE_CODE_OAUTH_TOKENS` | yes    | one of the three | Several Claude subscription tokens, separated by commas or newlines. |
| `ANTHROPIC_API_KEY`        | yes    | one of the three | An Anthropic API key.                                                |

## Hosts

The extension reaches no host itself. A session reaches the model only through EDGAR's model proxy on loopback, which sends a Claude subscription token to `api.anthropic.com` first and an API key only when every subscription token is resting or refused. The session gets a session token, never a real credential.

## Mount it

```ts
import { defineConfig } from '@edgar/core';
import { claudeCode } from '@edgar/extension-claude-code';

export default defineConfig({
  extensions: [claudeCode()],
});
```

The variable map works as for any extension: the model proxy reads each of these variables under the name the mount maps it to.

## Limits

- A runtime runs only in agent sessions: a Linux worker with systemd and all six session variables. See [Sessions and sandbox](../../docs/concepts/sessions-and-sandbox.md).
- `claude` must be installed on the worker, in a folder on `EDGAR_SESSION_PATH` (by default `/usr/local/bin:/usr/bin:/bin`).

More: [Claude Code guide](../../docs/guides/claude-code.md).
