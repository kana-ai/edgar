# Codex

The `codex` extension gives EDGAR read-only agent sessions, such as reviews, with the Codex command line. It fills one slot, `runtime`.

## What it does

- An agent uses it when its `AGENT.md` says `runtime: codex`.
- Each turn runs one `codex exec` process inside the session's sandboxed unit, with approvals off and hosted web search off.
- It runs read-only sessions only. EDGAR's session unit is its sandbox, with the checkout read-only.
- When the `AGENT.md` sets `effort`, EDGAR passes it as `model_reasoning_effort`, which takes the same five levels.
- EDGAR puts the agent's instructions ahead of the first message, so Codex keeps its own system prompt. Codex reads the repository's `AGENTS.md` from its working folder itself, so EDGAR adds only the repository's `CLAUDE.md`, fenced. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md#what-a-session-sees).

## Before you start

You need:

- A Linux worker with systemd and all six session variables set. A runtime runs only in agent sessions. See [Sessions and sandbox](../concepts/sessions-and-sandbox.md) and [Environment](../reference/environment.md#edgard).
- The Codex command line (`codex`), version 0.172.0 or later, installed on the worker in a folder on `EDGAR_SESSION_PATH`. See OpenAI's [Codex CLI](https://developers.openai.com/codex/cli).
- An OpenAI API key from the [OpenAI platform](https://platform.openai.com/api-keys). Members can also store a ChatGPT login, as [below](#use-a-chatgpt-plan).

## Set it up

1. Install `codex` on the worker, in a folder on `EDGAR_SESSION_PATH` (by default `/usr/local/bin:/usr/bin:/bin`). That is the only `PATH` a session sees.
2. Set `OPENAI_API_KEY` in the workspace `.env`.
3. Mount the extension in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { codex } from '@edgar/extension-codex';

   export default defineConfig({
     extensions: [codex()],
   });
   ```

4. Set `runtime: codex` in each `AGENT.md` that should use it, such as a reviewer. The agent must not have a tool that writes the checkout.
5. Run `edgar doctor <workspace>`. It runs `codex --version` from the session `PATH`.

### Use a ChatGPT plan

Members can store a ChatGPT login, so runs use their ChatGPT plan before any API key. It needs `EDGAR_SECRET_KEY`. Make a login for EDGAR alone, in an empty Codex home, and store its `auth.json`, from the command line or in Settings:

```bash
export CODEX_HOME="$(mktemp -d)"
codex -c cli_auth_credentials_store='"file"' login   # sign in with ChatGPT; the file store writes auth.json
edgar credentials add --provider openai --kind subscription < "$CODEX_HOME/auth.json"
rm -r "$CODEX_HOME"
```

In Settings › Model keys, choose **Add a model key**, the provider OpenAI and the kind Subscription, paste the whole `auth.json` into **Login file**, then remove the Codex home the same way. Settings checks the file exactly as `edgar credentials add` does.

- EDGAR keeps the login's tokens and account, never an API key the file holds. It seals them with `EDGAR_SECRET_KEY` and never shows them again. Adding the login makes no call.
- The login's refresh token changes each time it is renewed, so two programs cannot share one login: the first to renew it signs the other out. That is why the login above is made for EDGAR alone.
- EDGAR renews the access token five minutes before it expires, or after the backend answers 401, and then sends the request once more. One renewal per login runs at a time in a worker, and the new tokens are saved before they are used.
- When OpenAI refuses to renew a login, it is marked `broken` and the next credential answers. Make a new login and add it again. `edgar credentials test` renews a login, which also brings back a `broken` one whose refresh token still works.
- The agent's model must be one that your ChatGPT plan offers in Codex, and it needs a price in EDGAR, like any model.

## Options

None. Pass nothing, or `{}`.

## Environment variables

| Variable         | Required | What it is                                                            |
| ---------------- | -------- | --------------------------------------------------------------------- |
| `OPENAI_API_KEY` | yes      | An OpenAI API key, used after every stored ChatGPT login and API key. |

A mount can rename the variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting). The model proxy reads it under the name the mount maps it to.

It is a secret. The session never sees a real credential. EDGAR points Codex at the model proxy with its own model provider entry, over https, so Codex reads the session token as its key. Codex sends the same request whatever the credential, and the proxy picks where it goes. It tries the OpenAI credentials in this order, each at most once per request:

1. The ChatGPT login of the member who started the run. A request on a ChatGPT login goes to the ChatGPT backend that serves Codex on a ChatGPT plan.
2. The stored API keys of the member who started the run. These go to the OpenAI API.
3. `OPENAI_API_KEY`, last.

A rate limit (HTTP 429) or a refusal (HTTP 401) moves the request to the next credential, as [Environment: model providers](../reference/environment.md#model-providers) describes.

## Hosts it reaches

None. The extension reaches no host itself. A session reaches the model only through EDGAR's model proxy on loopback. The proxy sends a request on a ChatGPT login to `chatgpt.com`, and a request on an API key to `api.openai.com`.

## Limits

- Codex has no pre-tool hook, so EDGAR's guard cannot judge its tool calls. It runs read-only sessions only, such as a reviewer. An agent with a tool that writes the checkout fails on `codex`.
- It does not resume a session. A session left open by a crash or a restart opens again from the start, and the step sends its task again.
- The workspace environment has no variable for a ChatGPT login. Only a member's stored login is used.
- A plan limit rests a login until the reset the backend sends in `retry-after`, or for one minute when it sends none, so a login past its limit is tried again each minute.
- A login of a FedRAMP ChatGPT workspace, which Codex sends to a separate backend, is not supported.

## Errors

The extension has no error catalog of its own. It returns these codes of `@edgar/runtime`, from `packages/runtime/src/error.ts`:

| Code                                | When                                                          | Fix                                                                                     |
| ----------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `error_runtime_read_only`           | An agent that writes asks for `codex`.                        | Use another runtime for that agent.                                                     |
| `error_runtime_resume_unsupported`  | A step asks Codex to resume a session.                        | Nothing. EDGAR opens the session again.                                                 |
| `error_runtime_binary_missing`      | `codex` is not on the session `PATH`.                         | Install it in a folder on `EDGAR_SESSION_PATH`.                                         |
| `error_runtime_version_unsupported` | `codex` is older than 0.172.0.                                | Update Codex on the worker.                                                             |
| `error_guard_unreachable`           | The session's guard does not answer.                          | Check the worker's log for the guard.                                                   |
| `error_runtime_unauthenticated`     | The provider refused the credential.                          | Set a valid key, or add a new login.                                                    |
| `error_runtime_rate_limited`        | The provider is limiting requests.                            | Wait. EDGAR tries again.                                                                |
| `error_runtime_overloaded`          | The provider is overloaded.                                   | Wait. EDGAR tries again.                                                                |
| `error_runtime_refused`             | The model refused the task under its provider's usage policy. | Nothing. EDGAR tries the fallback model; when that refuses too, a person does the task. |
| `error_runtime_context_too_long`    | The conversation no longer fits the model.                    | Split the task, or use a model with a larger context.                                   |
| `error_runtime_setup_failed`        | Codex could not set itself up in the session sandbox.         | Check the worker's log, and the Codex version.                                          |
| `error_runtime_budget_stopped`      | The session reached its spending cap.                         | Raise the cap, or narrow the task.                                                      |
| `error_runtime_unexpected`          | Codex failed in a way EDGAR cannot place.                     | Report it with the logged cause.                                                        |
| `error_credential_missing`          | The proxy has no OpenAI credential, or all rest.              | Set `OPENAI_API_KEY`, or add a ChatGPT login.                                           |
| `error_credential_login_invalid`    | The stored file is not a ChatGPT login.                       | Sign in to `codex login` with ChatGPT, and send `auth.json`.                            |
| `error_credential_refused`          | OpenAI refused to renew the login.                            | Make a new login and add it again.                                                      |

`error_credential_missing` names `api.openai.com`. It means no ChatGPT login, stored API key or `OPENAI_API_KEY` is set, or every one rests after a limit. Set `OPENAI_API_KEY` in the workspace `.env`, add a ChatGPT login, or wait for the limit to reset. `error_credential_refused` shows in `edgar credentials test`. Every code is in [Error codes](../reference/errors.md#edgarruntime).

## Troubleshooting

- **`edgar doctor` says the variable is missing.** Set `OPENAI_API_KEY` in the workspace `.env`.
- **Agent steps never run.** The worker has no session variables. Set all six, or none. See [Environment](../reference/environment.md#edgard).
- **An implementing agent fails at once on `codex`.** Codex runs read-only agents only. Give that agent a Claude runtime.
- **Runs use the API key, not the ChatGPT plan.** The member who started the run has no stored login, or it is `broken` or resting after a plan limit. Run `edgar credentials test`.
- **A login stops working after you used it elsewhere.** Another program renewed it and signed EDGAR out. Make a login for EDGAR alone and add it again.
- **`error_session_runtime_unconfigured`.** An agent names the `edgar` runtime, which has no model yet. Set another runtime in its `AGENT.md`.
