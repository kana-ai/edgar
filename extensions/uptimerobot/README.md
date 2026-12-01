# @edgar/extension-uptimerobot

Turns UptimeRobot monitors that are down into incidents: one open work item per monitor, resolved when it is back up, and one item for a monitor that keeps flapping. It also gives the account's downtime history as logs, so an agent can read when a monitor went down and why. It only reads.

```ts
import { defineConfig } from '@edgar/core';
import { uptimerobot } from '@edgar/extension-uptimerobot';

export default defineConfig({
  extensions: [uptimerobot()],
});
```

Full guide: [docs/guides/uptimerobot.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/uptimerobot.md)
