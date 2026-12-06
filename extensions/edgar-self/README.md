# @edgar/extension-edgar-self

Turns EDGAR's own faults into incidents or tracker tickets, so EDGAR or a person can fix them. Runs that failed on EDGAR's own fault become log lines an agent can read, less the known decisions; a feeder groups them into one work item per kind of fault, and an `[[investigate]]` entry files one ticket per kind, within a daily cap, in the team and to the person the options name.

```ts
import { edgarSelf } from '@edgar/extension-edgar-self';

edgarSelf();
```

Full guide: [docs/guides/edgar-self.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/edgar-self.md)
