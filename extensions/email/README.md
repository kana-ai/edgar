# @edgar/extension-email

Sends EDGAR's notices by email, through SendGrid. It mails a fixed list of addresses, the workspace's admins, about a feed or a credential a person must fix, and mails a person their own notices when they hear them by email, such as a review done. Pull requests and questions go to chat, never to the list. It only sends; answers by email are not heard.

```ts
import { defineConfig } from '@edgar/core';
import { email } from '@edgar/extension-email';

export default defineConfig({
  extensions: [email({ to: ['team@example.com'] })],
});
```

Full guide: [docs/guides/email.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/email.md)
