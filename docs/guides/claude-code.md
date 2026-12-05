# Claude Code

The `claude-code` extension gives EDGAR agent sessions with the Claude Code command line. It fills one slot, `runtime`.

## What it does

- An agent uses it when its `AGENT.md` says `runtime: claude-code`.
- Each turn runs one `claude` process inside the session's sandboxed unit, resumed by session id.
- Every tool call goes through EDGAR's guard, through a `PreToolUse` hook that runs `edgar guard`. A hook that fails or times out blocks the call.
- Claude Code asks again about some calls the guard already allowed, such as an edit of a file it protects or a shell command it wants approved, and a session has nobody to ask. A `PermissionRequest` hook answers for every such call: the guard is the one authority, so an edit is allowed anywhere inside the checkout except its `.git` folder and the settings, hooks and scripts of a `.claude` folder (its Markdown notes stay editable), an edit anywhere else is refused, and every other call is allowed. See [the guard](../concepts/sessions-and-sandbox.md#the-guard).
- Only the session's own tools exist, and none is pre-allowed. User settings and MCP servers are off, but for the host's own, which serves the [tools of extensions](../concepts/sessions-and-sandbox.md#tools-of-extensions) the session holds.
- When the `AGENT.md` sets `effort`, EDGAR passes it as `--effort`.
- EDGAR adds the agent's instructions to Claude Code's own system prompt with `--append-system-prompt`, so Claude Code keeps its default prompt.
- It loads no settings, hooks or `CLAUDE.md` from the repository. The repository's `CLAUDE.md` and `AGENTS.md` reach the session's first message instead, fenced. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md#what-a-session-sees).

## Before you start

You need:

- A Linux worker with systemd and all six session variables set. A runtime runs only in agent sessions. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md) and [Environment](../reference/environment.md#edgard).
- The Claude Code command line (`claude`), version 2.1.332 or later, installed on the worker in a folder on `EDGAR_SESSION_PATH`. See Anthropic's [Claude Code setup](https://docs.anthropic.com/en/docs/claude-code/setup).
- A Claude subscription token, made with `claude setup-token`, or an Anthropic API key from the [Anthropic Console](https://console.anthropic.com/settings/keys).

## Set it up

1. Install `claude` on the worker, in a folder on `EDGAR_SESSION_PATH` (by default `/usr/local/bin:/usr/bin:/bin`). That is the only `PATH` a session sees.
2. Set `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKENS` or `ANTHROPIC_API_KEY` in the workspace `.env`.
3. Mount the extension in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { claudeCode } from '@edgar/extension-claude-code';

   export default defineConfig({
     extensions: [claudeCode()],
   });
   ```

4. Set `runtime: claude-code` in each `AGENT.md` that should use it.
5. Run `edgar doctor <workspace>`. It runs `claude --version` from the session `PATH`.

## Options

None. Pass nothing, or `{}`.

To cap how much of a shell command's output a session keeps in its context, set `tool_output_cap` under `[agents]` in `edgar.toml`. The session's settings then carry it as `BASH_MAX_OUTPUT_LENGTH`. See [`[agents]`](../reference/configuration.md#agents).

## Environment variables

Set at least one of the three.

| Variable                   | Required         | What it is                                                           |
| -------------------------- | ---------------- | -------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN`  | one of the three | A Claude subscription token.                                         |
| `CLAUDE_CODE_OAUTH_TOKENS` | one of the three | Several Claude subscription tokens, separated by commas or newlines. |
| `ANTHROPIC_API_KEY`        | one of the three | An Anthropic API key.                                                |

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting). The model proxy reads each one under the name the mount maps it to.

Each is a secret. The session never sees a real credential. EDGAR's model proxy holds the Claude subscription tokens and API keys and sends them to the provider: subscription tokens first, members' stored ones and then `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKENS`, and API keys last, `ANTHROPIC_API_KEY` at the very end. See [Environment: model providers](../reference/environment.md#model-providers). The session gets a session token and the proxy's address instead.

## Hosts it reaches

None. The extension reaches no host itself. A session reaches the model only through EDGAR's model proxy on loopback. The proxy sends the request to `api.anthropic.com`.

## Limits

- A runtime runs only in agent sessions: a Linux worker with systemd and all six session variables.
- `claude` must be version 2.1.332 or later.
- A session that Claude Code no longer has cannot be resumed. EDGAR opens a new session for the step instead.

## Errors

The extension has no error catalog of its own. It returns these codes of `@edgar/runtime`, from `packages/runtime/src/error.ts`:

| Code                                | When                                                          | Fix                                                                                     |
| ----------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `error_runtime_binary_missing`      | `claude` is not on the session `PATH`.                        | Install it in a folder on `EDGAR_SESSION_PATH`.                                         |
| `error_runtime_version_unsupported` | `claude` is older than 2.1.332.                               | Update Claude Code on the worker.                                                       |
| `error_guard_unreachable`           | The session's guard does not answer.                          | Check the worker's log for the guard.                                                   |
| `error_runtime_unauthenticated`     | The provider refused the credential.                          | Set a valid token or key.                                                               |
| `error_runtime_rate_limited`        | The provider is limiting requests.                            | Wait. EDGAR tries again.                                                                |
| `error_runtime_overloaded`          | The provider is overloaded.                                   | Wait. EDGAR tries again.                                                                |
| `error_runtime_refused`             | The model refused the task under its provider's usage policy. | Nothing. EDGAR tries the fallback model; when that refuses too, a person does the task. |
| `error_runtime_context_too_long`    | The conversation no longer fits the model.                    | Split the task, or use a model with a larger context.                                   |
| `error_runtime_conversation_lost`   | Claude Code no longer has the session to resume.              | Nothing. EDGAR opens a new session.                                                     |
| `error_runtime_budget_stopped`      | The session reached its spending cap.                         | Raise the cap, or narrow the task.                                                      |
| `error_runtime_unexpected`          | Claude Code failed in a way EDGAR cannot place.               | Report it with the logged cause.                                                        |
| `error_credential_missing`          | The proxy has no Claude credential, or all rest.              | Set `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKENS`.                                  |

`error_credential_missing` names `api.anthropic.com`. It means no Claude subscription token or Anthropic key is set, or every one rests after a limit. Set `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKENS` or `ANTHROPIC_API_KEY` in the workspace `.env`, or wait for the limit to reset. Every code is in [Error codes](../reference/errors.md#edgarruntime).

## Troubleshooting

- **`edgar doctor` says the variables are missing.** Set one of the three in the workspace `.env`.
- **Agent steps never run.** The worker has no session variables. Set all six, or none. See [Environment](../reference/environment.md#edgard).
- **Runs fail with `error_runtime_binary_missing` though `claude` is installed.** It is not in a folder on `EDGAR_SESSION_PATH`. A session sees no other `PATH`.
- **A tool call is blocked with no reason from the agent.** The guard refused it, or its hook failed or timed out. Read the run's transcript.
- **`error_session_runtime_unconfigured`.** An agent names the `edgar` runtime, which has no model yet. Set `runtime: claude-code` in its `AGENT.md`.
