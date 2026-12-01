# @edgar/extension-linear

Connects EDGAR to Linear with an API key. Its feeder turns Linear issues into work items, newest changes first, and can take only the cards assigned to EDGAR's own user, as one queue for many projects. Its tracker writes comments, the status, labels, the "seen" reaction and EDGAR as the assignee back to an issue, and files new cards for chat asks and log investigations.

```ts
import { defineConfig } from '@edgar/core';
import { linear } from '@edgar/extension-linear';

export default defineConfig({
  extensions: [linear({ teams: ['ENG'], label: 'edgar' })],
});
```

Full guide: [docs/guides/linear.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/linear.md)
