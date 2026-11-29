# Codex

Gives EDGAR a runtime: agent sessions with the Codex command line. An agent uses it when its `AGENT.md` says `runtime: codex`.

## What it gives

- **Runtime:** one `codex exec` process per turn, inside the session's sandboxed unit, in Codex's own read-only sandbox, with approvals off and hosted web search off.
- EDGAR points Codex at its model proxy with its own provider entry, over https, so Codex reads the session token as its key.
- The agent's `effort`, when its `AGENT.md` sets one, is passed as `model_reasoning_effort`, which takes the same five levels.
- Codex reads the checkout's `AGENTS.md` itself. EDGAR adds the checkout's `CLAUDE.md`, fenced, to the first message.

## Options

None. Pass nothing, or `{}`.

## Variables

| Variable         | Secret | Required | What it is                                                            |
| ---------------- | ------ | -------- | --------------------------------------------------------------------- |
| `OPENAI_API_KEY` | yes    | yes      | An OpenAI API key, used after every stored ChatGPT login and API key. |

## Hosts

The extension reaches no host itself. A session reaches the model only through EDGAR's model proxy on loopback. The proxy sends a request on a member's stored ChatGPT login to the ChatGPT backend at `chatgpt.com`, and a request on an API key, `OPENAI_API_KEY` last, to `api.openai.com`. The session gets a session token, never a credential. See [Codex: use a ChatGPT plan](../../docs/guides/codex.md#use-a-chatgpt-plan).

## Mount it

```ts
import { defineConfig } from '@edgar/core';
import { codex } from '@edgar/extension-codex';

export default defineConfig({
  extensions: [codex()],
});
```

The variable map works as for any extension, but the model proxy reads `OPENAI_API_KEY` under its own name. A renamed variable passes the check, yet sessions cannot reach the model. Keep the default name:

```ts
codex({}, { id: 'codex' });
```

## Limits

- A runtime runs only in agent sessions: a Linux worker with systemd and all six session variables. See [Sessions and sandbox](../../docs/concepts/sessions-and-sandbox.md).
- Codex has no pre-tool hook, so EDGAR's guard cannot judge its tool calls. It runs read-only sessions only, such as a reviewer. An agent with a tool that writes the slot fails on `codex`.
- It does not resume a session.
- `codex` must be installed on the worker, in a folder on `EDGAR_SESSION_PATH`.

More: [Codex guide](../../docs/guides/codex.md).
