# @edgar/extension-edgar-self

Turns EDGAR's own failed runs into incidents, so EDGAR can triage and fix its own bugs. Runs that failed with a bug become log lines an agent can read, and a feeder groups them into one work item per kind of failure.

```ts
import { edgarSelf } from '@edgar/extension-edgar-self';

edgarSelf();
```

Full guide: [docs/guides/edgar-self.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/edgar-self.md)
