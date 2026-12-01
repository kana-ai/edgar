# @edgar/extension-claude-sdk

Gives EDGAR agent sessions driven with the Claude Agent SDK, with the same guard as Claude Code. `edgard` drives each turn, and the `claude` command line the SDK starts runs inside the session's sandboxed unit, so `claude` must be installed on the worker. The session signs in through EDGAR's model proxy, so it never sees a real credential.

```ts
import { claudeSdk } from '@edgar/extension-claude-sdk';

claudeSdk();
```

Full guide: [docs/guides/claude-sdk.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/claude-sdk.md)
