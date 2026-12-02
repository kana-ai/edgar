# @edgar/extension-anthropic

The Anthropic model provider. The Claude runtimes, `claude-code` and `claude-sdk`, call Anthropic's Messages API through it, so mounting either runtime brings it along.

It tells EDGAR's model proxy:

- where calls go: `api.anthropic.com`, under the proxy path `/anthropic`;
- which variables a session's client reads, `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY`, which hold the proxy's URL and the session token, never a real key;
- which workspace variables hold credentials: `ANTHROPIC_API_KEY`, and the Claude subscription tokens in `CLAUDE_CODE_OAUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKENS`;
- how an answer reports the tokens it used, so each call is priced.

```ts
import { anthropic } from '@edgar/extension-anthropic';
```
