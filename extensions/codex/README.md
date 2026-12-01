# @edgar/extension-codex

Gives EDGAR read-only agent sessions, such as reviews, with the Codex command line. Each turn runs `codex exec` inside the session's sandboxed unit. The session signs in through EDGAR's model proxy, on a member's ChatGPT plan or an OpenAI API key, so it never sees a real credential.

```ts
import { codex } from '@edgar/extension-codex';

codex();
```

Full guide: [docs/guides/codex.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/codex.md)
