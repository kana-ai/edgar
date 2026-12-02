# @edgar/extension-anthropic

The Anthropic model provider. The Claude runtimes, `claude-code` and `claude-sdk`, call Anthropic's Messages API through it, so mounting either runtime brings it along.

It tells EDGAR's model proxy:

- where calls go: `api.anthropic.com`, under the proxy path `/anthropic`;
- which variables a session's client reads, `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY`, which hold the proxy's URL and the session token, never a real key;
- which workspace variables hold credentials: `ANTHROPIC_API_KEY`, and the Claude subscription tokens in `CLAUDE_CODE_OAUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKENS`;
- which calls clients may make, the Messages call and its token count, and the schema each body must match, which refuses server tools, MCP servers and any source the provider would fetch;
- how a request is signed: an API key in `x-api-key`, a subscription token as a bearer with its beta flag and the Claude Code system line, and only the allowed beta flags passed on;
- the smallest call that tests a credential;
- how an answer reports the tokens it used, so each call is priced;
- how a limited credential rests: across every model, until the reset Anthropic's rate-limit headers name.

```ts
import { anthropic } from '@edgar/extension-anthropic';
```
