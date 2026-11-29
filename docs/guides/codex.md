# Codex

The `codex` extension gives EDGAR a **runtime**: agent sessions and reviews with the Codex command line.

A runtime runs only in agent sessions, so it needs a Linux worker with the session variables set. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md).

## The smallest example

```ts
import { defineConfig } from '@edgar/core';
import { codex } from '@edgar/extension-codex';

export default defineConfig({
  extensions: [codex()],
});
```

An agent uses it when its `AGENT.md` says `runtime: codex`. When the `AGENT.md` also sets `effort`, EDGAR passes it as `model_reasoning_effort`, which takes the same five levels.

EDGAR puts the agent's instructions ahead of the first message, so Codex keeps its own system prompt. Codex reads the repository's `AGENTS.md` from its working folder itself, so EDGAR adds only the repository's `CLAUDE.md`, fenced. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md#what-a-session-sees).

## Options

None. Pass nothing, or `{}`.

## Environment

| Variable         | Required | Meaning                                                               |
| ---------------- | -------- | --------------------------------------------------------------------- |
| `OPENAI_API_KEY` | yes      | An OpenAI API key, used after every stored ChatGPT login and API key. |

## How it signs in

The session never sees a real credential. EDGAR's model proxy holds every credential and sends it to the provider. The session gets a session token and the proxy's address instead.

EDGAR points Codex at the proxy with its own model provider entry, so Codex reads the session token as its key. Codex sends the same request whatever the credential, and the proxy picks where it goes. It tries the OpenAI credentials in this order, each at most once per request:

1. ChatGPT logins that members stored: the one of the member who started the run first, then the others, oldest first. A request on a ChatGPT login goes to the ChatGPT backend that serves Codex on a ChatGPT plan.
2. The stored API keys of the member who started the run, then the API keys other members lend. These go to the OpenAI API.
3. `OPENAI_API_KEY`, last.

A rate limit (HTTP 429) or a refusal (HTTP 401) moves the request to the next credential, as described in [Environment: model providers](../reference/environment.md#model-providers).

## Use a ChatGPT plan

Members can store a ChatGPT login, so runs use their ChatGPT plan before any API key. It needs `EDGAR_SECRET_KEY`. Make a login for EDGAR alone, in an empty Codex home, and store its `auth.json`:

```bash
export CODEX_HOME="$(mktemp -d)"
codex -c cli_auth_credentials_store='"file"' login   # sign in with ChatGPT; the file store writes auth.json
edgar credentials add --provider openai --kind subscription < "$CODEX_HOME/auth.json"
rm -r "$CODEX_HOME"
```

- EDGAR keeps the login's tokens and account, never an API key the file holds. It seals them with `EDGAR_SECRET_KEY` and never shows them again. Adding the login makes no call.
- The login's refresh token changes each time it is renewed, so two programs cannot share one login: the first to renew it signs the other out. That is why the login above is made for EDGAR alone.
- EDGAR renews the access token five minutes before it expires, or after the backend answers 401, and then sends the request once more. One renewal per login runs at a time in a worker, and the new tokens are saved before they are used.
- When OpenAI refuses to renew a login, it is marked `broken` and the next credential answers. Make a new login and add it again. `edgar credentials test` renews a login, which also brings back a `broken` one whose refresh token still works.
- The agent's model must be one that your ChatGPT plan offers in Codex, and it needs a price in EDGAR, like any model.

## Limits

- Codex has no pre-tool hook, so EDGAR's guard cannot judge its tool calls. It runs read-only sessions only, in Codex's own read-only sandbox, such as a reviewer. An agent with a tool that writes the slot cannot use it.
- It does not resume a session.
- The workspace environment has no variable for a ChatGPT login. Only a member's stored login is used.
- A plan limit rests a login until the reset the backend sends in `retry-after`, or for one minute when it sends none, so a login past its limit is tried again each minute.
- A login of a FedRAMP ChatGPT workspace, which Codex sends to a separate backend, is not supported.

The Codex command line (`codex`) must be installed on the worker, in a folder on `EDGAR_SESSION_PATH` (by default `/usr/local/bin:/usr/bin:/bin`).

## When something fails

| You see                                                  | What to do                                                                                                                                                                             |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edgar doctor` says the variables are missing            | Set them in the workspace `.env`.                                                                                                                                                      |
| `error_credential_missing` in the worker log             | The model proxy has no credential for that provider, or every one rests after a limit. Set `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the workspace `.env`. |
| `error_credential_login_invalid`                         | The file is not a ChatGPT login. Sign in to `codex login` with ChatGPT, not with an API key, and send the whole `auth.json`.                                                           |
| `error_credential_refused` from `edgar credentials test` | OpenAI refused to renew the login, so it is marked `broken`. Make a new login and add it again.                                                                                        |
| `error_session_runtime_unconfigured`                     | An agent names the `edgar` runtime, which has no model yet. Use another runtime.                                                                                                       |
| Agent steps never run                                    | The worker has no session variables. Set all six, or none. See [Environment](../reference/environment.md#edgard).                                                                      |

Runtime codes are in [Error codes](../reference/errors.md#edgarruntime).
