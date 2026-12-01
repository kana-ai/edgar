# @edgar/extension-aikido

Turns open Aikido security issues into work items: one per issue group, or one per project when its places name several, with its severity and every place Aikido found it. A group that is fixed, ignored or snoozed has its work item archived. It only reads, unless you let a team member's word ignore a finding in Aikido.

```ts
import { defineConfig } from '@edgar/core';
import { aikido } from '@edgar/extension-aikido';

export default defineConfig({
  extensions: [aikido({ region: 'eu' })],
});
```

Full guide: [docs/guides/aikido.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/aikido.md)
