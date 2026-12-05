# @edgar/extension-slack

Lets EDGAR talk with people in Slack, over Socket Mode, so EDGAR needs no public URL. It posts pull requests ready for review, questions and how a run ended, sends a review done to the person who asked for it as a direct message, and reminds people of open questions. It hears answers as button presses, thread replies and direct messages. A mention or direct message asks EDGAR a question, which it answers in the thread, or asks for work, which it files as a card.

```ts
import { defineConfig } from '@edgar/core';
import { slack } from '@edgar/extension-slack';

export default defineConfig({
  extensions: [
    slack({ requests: 'C0123456789', questions: 'C0123456789', domains: ['example.com'] }),
  ],
});
```

Full guide: [docs/guides/slack.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/slack.md)
