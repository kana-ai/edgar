# @edgar/extension-claude-code

Gives EDGAR agent sessions with the Claude Code command line. Each turn runs `claude` inside the session's sandboxed unit, and every tool call goes through EDGAR's guard. The session signs in through EDGAR's model proxy, so it never sees a real credential.

```ts
import { claudeCode } from '@edgar/extension-claude-code';

claudeCode();
```

Full guide: [docs/guides/claude-code.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/claude-code.md)
