# @edgar/extension-email

Sends EDGAR's notices by email, through SendGrid: one mail per notice to a fixed list of addresses. It sends pull requests ready for review, questions and cards only a person can resolve, and, when you turn them on, notices about EDGAR's own health. A review done goes only to the person who asked for it, never to the list. It only sends; answers by email are not heard.

```ts
import { defineConfig } from '@edgar/core';
import { email } from '@edgar/extension-email';

export default defineConfig({
  extensions: [email({ to: ['team@example.com'] })],
});
```

Full guide: [docs/guides/email.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/email.md)
