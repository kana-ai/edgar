# Claude Agent SDK

Gives EDGAR a runtime: agent sessions driven with the Claude Agent SDK, with the same guard as Claude Code. An agent uses it when its `AGENT.md` says `runtime: claude-sdk`.

## What it gives

- **Runtime:** `edgard` drives each turn with the SDK. The `claude` command line the SDK starts runs as a piped process inside the session's sandboxed unit, never on the host, with the session environment only.
- Every tool call goes through EDGAR's guard, as a pre-tool hook. Sessions can be resumed.
- The agent's `effort`, when its `AGENT.md` sets one, is passed as the SDK's `effort` option.
- The SDK keeps Claude Code's own system prompt (the `claude_code` preset). EDGAR appends the agent's prompt to it, and loads no settings or hooks from the checkout (`settingSources: []`). The checkout's `CLAUDE.md` and `AGENTS.md` come in the first message, fenced. See [Sessions and sandbox](../../docs/concepts/sessions-and-sandbox.md#what-a-session-sees).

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
import { claudeSdk } from '@edgar/extension-claude-sdk';

export default defineConfig({
  extensions: [claudeSdk()],
});
```

The variable map works as for any extension, but the model proxy reads `ANTHROPIC_API_KEY` under its own name. A renamed variable passes the check, yet sessions cannot reach the model. Keep the default name:

```ts
claudeSdk({}, { id: 'claude-sdk' });
```

## Limits

- A runtime runs only in agent sessions: a Linux worker with systemd and all six session variables. See [Sessions and sandbox](../../docs/concepts/sessions-and-sandbox.md).
- `claude` must be installed on the worker, in a folder on `EDGAR_SESSION_PATH`.
- The check passes with either variable, but the model proxy sends only `ANTHROPIC_API_KEY` upstream.
- `edgar init --preset starter` does not mount it. Add it yourself.

More: [Claude Agent SDK guide](../../docs/guides/claude-sdk.md).
