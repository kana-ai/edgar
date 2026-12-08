# @edgar/extension-vanta

Turns failing Vanta tests into work items, with their failing resources, remediation text and, for a failing website listed in its `websites` option, a live check of what the site does today, and archives an item when its test passes again. It only reads, unless you let a team member's word deactivate a test's failing resources in Vanta. It can also deactivate the pull requests a test fails on that were merged without review in your internal repositories.

```ts
import { defineConfig } from '@edgar/core';
import { vanta } from '@edgar/extension-vanta';

export default defineConfig({
  extensions: [vanta()],
});
```

Full guide: [docs/guides/vanta.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/vanta.md)
