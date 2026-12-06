# @edgar/extension-email

Sends EDGAR's notices by email, through SendGrid. It mails a fixed list of addresses, the workspace's admins, about a feed or a credential a person must fix, and sends a person's own notices, such as a review done, to that same list with the person named in the subject, so nobody outside the list gets mail; with `personal: 'self'` they go to the person's sign-in address instead. Pull requests and questions go to chat, never to the list. It only sends; answers by email are not heard.

```ts
import { defineConfig } from '@edgar/core';
import { email } from '@edgar/extension-email';

export default defineConfig({
  extensions: [email({ to: ['team@example.com'] })],
});
```

Full guide: [docs/guides/email.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/email.md)
