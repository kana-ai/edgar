# @edgar/extension-github

Connects EDGAR to GitHub with a token, or as a GitHub App. Its feeder turns issues, Dependabot alerts, or pull requests people hand over for review into work items. Its tracker writes comments, status labels and the "seen" reaction back to an issue. Its forge makes branches and commits, opens pull requests ready for review, reads and reruns checks, and posts reviews with one-click suggestions. It never approves or merges. Its read-only tool `search_code` lets an agent search the code of the workspace's repositories.

```ts
import { defineConfig } from '@edgar/core';
import { github } from '@edgar/extension-github';

export default defineConfig({
  extensions: [github({ repos: ['acme/api'], label: 'edgar' })],
});
```

Full guide: [docs/guides/github.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/github.md)
