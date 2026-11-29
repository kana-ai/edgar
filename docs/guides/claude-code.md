# Claude Code

The `claude-code` extension gives EDGAR a **runtime**: agent sessions with the Claude Code command line. Every tool call goes through EDGAR's guard, through a `PreToolUse` hook that runs `edgar guard`.

A runtime runs only in agent sessions, so it needs a Linux worker with the session variables set. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md).

## The smallest example

```ts
import { defineConfig } from '@edgar/core';
import { claudeCode } from '@edgar/extension-claude-code';

export default defineConfig({
  extensions: [claudeCode()],
});
```

An agent uses it when its `AGENT.md` says `runtime: claude-code`. When the `AGENT.md` also sets `effort`, EDGAR passes it as `--effort`.

EDGAR adds the agent's instructions to Claude Code's own system prompt with `--append-system-prompt`, so Claude Code keeps its default prompt. It loads no settings, hooks or `CLAUDE.md` from the repository. The repository's `CLAUDE.md` and `AGENTS.md` reach the session's first message instead, fenced. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md#what-a-session-sees).

## Options

None. Pass nothing, or `{}`.

## Environment

| Variable                   | Required         | Meaning                                                              |
| -------------------------- | ---------------- | -------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN`  | one of the three | A Claude subscription token.                                         |
| `CLAUDE_CODE_OAUTH_TOKENS` | one of the three | Several Claude subscription tokens, separated by commas or newlines. |
| `ANTHROPIC_API_KEY`        | one of the three | An Anthropic API key.                                                |

## How it signs in

The session never sees a real credential. EDGAR's model proxy holds the Claude subscription tokens and API keys and sends them to the provider: subscription tokens first, members' stored ones and then `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKENS`, and API keys last, `ANTHROPIC_API_KEY` at the very end. See [Environment: model providers](../reference/environment.md#model-providers). The session gets a session token and the proxy's address instead.

The Claude Code command line (`claude`) must be installed on the worker, in a folder on `EDGAR_SESSION_PATH` (by default `/usr/local/bin:/usr/bin:/bin`). That is the only `PATH` a session sees.

## When something fails

| You see                                       | What to do                                                                                                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edgar doctor` says the variables are missing | Set them in the workspace `.env`.                                                                                                                                                      |
| `error_credential_missing` in the worker log  | The model proxy has no credential for that provider, or every one rests after a limit. Set `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the workspace `.env`. |
| `error_session_runtime_unconfigured`          | An agent names the `edgar` runtime, which has no model yet. Use another runtime.                                                                                                       |
| Agent steps never run                         | The worker has no session variables. Set all six, or none. See [Environment](../reference/environment.md#edgard).                                                                      |

Runtime codes are in [Error codes](../reference/errors.md#edgarruntime).
