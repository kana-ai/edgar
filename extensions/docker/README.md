# @edgar/extension-docker

Reads the logs of Docker containers on the EDGAR host, through a read-only log proxy. An agent can read recent lines as evidence while it works, and serious lines become incidents, one work item per kind of error.

```ts
import { docker } from '@edgar/extension-docker';

docker({ minSeverity: 'error' });
```

Full guide: [docs/guides/docker.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/docker.md)
